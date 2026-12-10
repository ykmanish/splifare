'use client';

import { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Candy, Cookie, Plus, Trash2, Check } from 'lucide-react';
import Sheet from '@/components/ui/Sheet';
import Button from '@/components/ui/Button';
import { Input } from '@/components/ui/Field';
import { Stepper } from '@/components/ui/Controls';
import { SheetHeader, GroupLabel } from '@/components/ui/Blocks';
import { useApp } from '@/store/AppContext';
import { useToast } from '@/components/ui/Toast';
import { haptics } from '@/lib/haptics';

/**
 * The brand mark for a treat.
 *
 * Tries the logo sources the server found, best first, and falls through to
 * the emoji on the brand colour if none load — so a dead logo host or an
 * offline phone still shows a deliberate, branded disc rather than a broken
 * image. The disc itself is a soft wash of the brand colour in both themes.
 */
export function TreatLogo({ treat, size = 48 }) {
  const sources = useMemo(
    () => [treat.logoUrl, treat.logoFallbackUrl].filter(Boolean),
    [treat.logoUrl, treat.logoFallbackUrl],
  );
  const [idx, setIdx] = useState(0);
  useEffect(() => setIdx(0), [treat.logoUrl, treat.logoFallbackUrl]);

  const src = sources[idx];

  return (
    <span
      className="relative grid shrink-0 place-items-center overflow-hidden rounded-full ring-1 ring-black/5"
      style={{
        width: size,
        height: size,
        background: `color-mix(in srgb, ${treat.color || '#7a4b2b'} 16%, var(--surface-2))`,
      }}
    >
      {src ? (
        <img
          key={src}
          src={src}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="size-full object-contain p-1.5"
          onError={() => setIdx((i) => i + 1)}
        />
      ) : (
        <span style={{ fontSize: Math.round(size * 0.46), lineHeight: 1 }}>
          {treat.emoji || '🍫'}
        </span>
      )}
    </span>
  );
}

/** "3 left" styling, with a nudge of colour as the box empties. */
function leftTone(quantity) {
  if (quantity <= 0) return 'text-neg';
  if (quantity <= 2) return 'text-butter-deep';
  return 'text-ink-3';
}

export default function TreatsSheet({ open, onClose }) {
  const { treats, addTreat, updateTreat, takeTreat, deleteTreat } = useApp();
  const { toast } = useToast();

  const [name, setName] = useState('');
  const [qty, setQty] = useState(1);
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [editing, setEditing] = useState(null);

  // Start clean each time the sheet opens.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setName('');
      setQty(1);
      setEditing(null);
    }
  }

  const total = treats.reduce((sum, t) => sum + t.quantity, 0);

  async function onAdd(e) {
    e?.preventDefault?.();
    const clean = name.trim();
    if (!clean || adding) return;
    setAdding(true);
    try {
      const treat = await addTreat({ name: clean, quantity: qty });
      haptics.success();
      toast({ title: 'Added to the stash', description: `${treat.emoji} ${treat.name} · ${treat.quantity}` });
      setName('');
      setQty(1);
    } catch (err) {
      haptics.error();
      toast({ tone: 'error', title: 'Could not add that', description: err.message });
    } finally {
      setAdding(false);
    }
  }

  async function onTake(treat) {
    if (busyId || treat.quantity <= 0) return;
    setBusyId(treat.id);
    try {
      const next = await takeTreat(treat.id);
      haptics.success();
      toast({
        title: `Enjoy your ${treat.name} ${treat.emoji}`,
        description: next.quantity === 0 ? 'That was the last one.' : `${next.quantity} left in the stash.`,
      });
    } catch (err) {
      haptics.error();
      toast({ tone: 'error', title: 'Could not update that', description: err.message });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <Sheet open={open} onClose={onClose} size="lg">
        <div className="space-y-6">
          <SheetHeader
            title="Treats"
            subtitle={
              treats.length
                ? `${total} ${total === 1 ? 'treat' : 'treats'} across ${treats.length} ${treats.length === 1 ? 'kind' : 'kinds'}`
                : 'Track the snack stash — take one and your friends get a heads-up'
            }
          />

          {/* ---------------------------------------------- add */}
          <form onSubmit={onAdd}>
            <GroupLabel>Add to the stash</GroupLabel>
            <div className="rounded-[20px] bg-surface-2 p-3">
              <Input
                aria-label="Treat name"
                placeholder="KitKat Mini, Dairy Milk Silk…"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <div className="mt-3 flex items-center justify-between gap-3">
                <span className="flex items-center gap-2">
                  <span className="newq text-[12.5px] text-ink-3">How many</span>
                  <Stepper value={qty} onChange={setQty} min={1} max={9999} label="quantity" />
                </span>
                <Button
                  type="submit"
                  size="md"
                  icon={Plus}
                  loading={adding}
                  disabled={!name.trim()}
                >
                  Add
                </Button>
              </div>
            </div>
          </form>

          {/* ---------------------------------------------- list */}
          <div>
            <GroupLabel>In the stash</GroupLabel>

            {treats.length === 0 ? (
              <div className="rounded-[20px] bg-surface-2 px-5 py-10 text-center">
                <span className="mx-auto mb-3 grid size-12 place-items-center rounded-full bg-surface-3 text-ink-3">
                  <Candy size={22} strokeWidth={2} />
                </span>
                <p className="newq text-[14px] text-ink">Nothing in the stash yet</p>
                <p className="newq mt-1 text-[12.5px] text-ink-3">
                  Add what you ordered above and its logo fills itself in.
                </p>
              </div>
            ) : (
              <ul className="space-y-2.5">
                <AnimatePresence initial={false}>
                  {treats.map((treat) => {
                    const out = treat.quantity <= 0;
                    return (
                      <motion.li
                        key={treat.id}
                        layout
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.96 }}
                        transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
                        className={`flex items-center gap-3 rounded-[18px] bg-surface-2 p-3 ${out ? 'opacity-70' : ''}`}
                      >
                        <button
                          type="button"
                          onClick={() => setEditing(treat)}
                          className="flex min-w-0 flex-1 items-center gap-3 text-left tap"
                          aria-label={`Edit ${treat.name}`}
                        >
                          <TreatLogo treat={treat} />
                          <span className="min-w-0 flex-1">
                            <span className="newq block truncate text-[14.5px] text-ink">{treat.name}</span>
                            <span className={`num block text-[12px] ${leftTone(treat.quantity)}`}>
                              {out ? 'Out of stock' : `${treat.quantity} left`}
                              {treat.brand ? <span className="newq text-ink-3"> · {treat.brand}</span> : null}
                            </span>
                          </span>
                        </button>

                        <Button
                          type="button"
                          variant={out ? 'soft' : 'dark'}
                          size="sm"
                          icon={Cookie}
                          loading={busyId === treat.id}
                          disabled={out}
                          className="shrink-0"
                          onClick={() => onTake(treat)}
                        >
                          {out ? 'Out' : 'Took one'}
                        </Button>
                      </motion.li>
                    );
                  })}
                </AnimatePresence>
              </ul>
            )}
          </div>
        </div>
      </Sheet>

      <EditTreatSheet
        treat={editing}
        onClose={() => setEditing(null)}
        onSave={updateTreat}
        onDelete={deleteTreat}
      />
    </>
  );
}

/** A small editor for one treat: rename, correct the count, or remove it. */
function EditTreatSheet({ treat, onClose, onSave, onDelete }) {
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [qty, setQty] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);

  const [seen, setSeen] = useState(null);
  if (treat && treat.id !== seen) {
    setSeen(treat.id);
    setName(treat.name);
    setQty(treat.quantity);
    setConfirm(false);
  }
  if (!treat && seen !== null) setSeen(null);

  async function save() {
    const clean = name.trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      const patch = { quantity: qty };
      if (clean !== treat.name) patch.name = clean;
      await onSave(treat.id, patch);
      haptics.tap();
      onClose();
    } catch (err) {
      haptics.error();
      toast({ tone: 'error', title: 'Could not save', description: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (busy) return;
    setBusy(true);
    try {
      await onDelete(treat.id);
      toast({ tone: 'info', title: 'Removed from the stash', description: treat?.name });
      onClose();
    } catch (err) {
      toast({ tone: 'error', title: 'Could not remove', description: err.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open={!!treat} onClose={onClose} size="md">
      {treat && (
        <div className="space-y-6">
          <div className="flex items-center gap-3">
            <TreatLogo treat={treat} size={52} />
            <SheetHeader title="Edit treat" subtitle={treat.brand || 'Rename, restock or remove'} className="flex-1" />
          </div>

          <div>
            <GroupLabel>Name</GroupLabel>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Treat name" />
            <p className="newq mt-1.5 px-1 text-[11.5px] text-ink-3">
              Change the name and the logo is fetched again.
            </p>
          </div>

          <div className="flex items-center justify-between">
            <GroupLabel>In stock</GroupLabel>
            <Stepper value={qty} onChange={setQty} min={0} max={9999} label="quantity" />
          </div>

          {confirm ? (
            <div className="rounded-[16px] bg-blush p-4">
              <p className="newq text-[13.5px] text-ink">Remove {treat.name} from the stash?</p>
              <div className="mt-3 flex gap-2.5">
                <Button variant="soft" size="sm" className="flex-1" onClick={() => setConfirm(false)}>
                  Keep it
                </Button>
                <Button variant="danger" size="sm" className="flex-1" loading={busy} onClick={remove}>
                  Remove
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex gap-2.5">
              <Button
                variant="dangerSoft"
                size="md"
                icon={Trash2}
                className="shrink-0"
                onClick={() => setConfirm(true)}
                aria-label="Remove treat"
              />
              <Button size="md" icon={Check} className="flex-1" loading={busy} onClick={save}>
                Save
              </Button>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
