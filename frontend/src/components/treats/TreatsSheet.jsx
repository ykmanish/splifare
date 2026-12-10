'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Candy, Cookie, Plus, Trash2, Check, MoreHorizontal, Loader2, Users } from 'lucide-react';
import Sheet from '@/components/ui/Sheet';
import Button from '@/components/ui/Button';
import { Input } from '@/components/ui/Field';
import { Stepper } from '@/components/ui/Controls';
import { SheetHeader, GroupLabel } from '@/components/ui/Blocks';
import Avatar, { AvatarStack, PersonToggle, PersonChip } from '@/components/ui/Avatar';
import { useApp } from '@/store/AppContext';
import { useToast } from '@/components/ui/Toast';
import { haptics } from '@/lib/haptics';
import { firstName, relativeTime } from '@/lib/format';
import { api } from '@/lib/api';

/** Exact day + time for a take, e.g. "11 Dec 2026, 9:55 pm". */
function takenAt(at) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

/**
 * The brand mark for a treat.
 *
 * The image fills the whole disc (object-cover, no padding) so a square brand
 * icon sits edge-to-edge instead of floating in a boxy white square. It tries
 * the logo sources the server found, best first, and falls through to the emoji
 * on the brand colour if none load — so a dead logo host or an offline phone
 * still shows a deliberate, branded disc rather than a broken image.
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
          className="size-full object-cover"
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

const EMPTY_PREVIEW = { logoUrl: '', logoFallbackUrl: '', emoji: '🍫', color: '#7a4b2b' };

export default function TreatsSheet({ open, onClose }) {
  const { treats, friends, me, addTreat, updateTreat, takeTreat, deleteTreat } = useApp();
  const { toast } = useToast();

  // Resolve a treat's owner / shared friends to people for avatars and names.
  const peopleById = useMemo(() => {
    const map = new Map();
    if (me) map.set(me.id, me);
    for (const f of friends) map.set(f.id, f);
    return map;
  }, [friends, me]);

  const [name, setName] = useState('');
  const [qty, setQty] = useState(1);
  const [shareWith, setShareWith] = useState([]);
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [editing, setEditing] = useState(null);
  const [historyId, setHistoryId] = useState(null);

  // Live logo preview — resolve the name to a logo as they type, so the real
  // mark shows up before the treat is ever added.
  const [preview, setPreview] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  const reqId = useRef(0);

  // Start clean each time the sheet opens.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setName('');
      setQty(1);
      setShareWith([]);
      setEditing(null);
      setHistoryId(null);
      setPreview(null);
      setPreviewing(false);
    }
  }

  useEffect(() => {
    const clean = name.trim();
    if (clean.length < 2) {
      setPreview(null);
      setPreviewing(false);
      return;
    }
    setPreviewing(true);
    const myId = ++reqId.current;
    const timer = setTimeout(async () => {
      try {
        const { preview: p } = await api.identifyTreat(clean);
        if (myId === reqId.current) setPreview(p || null);
      } catch {
        if (myId === reqId.current) setPreview(null);
      } finally {
        if (myId === reqId.current) setPreviewing(false);
      }
    }, 550);
    return () => clearTimeout(timer);
  }, [name]);

  const previewTreat = preview
    ? { logoUrl: preview.logoUrl, logoFallbackUrl: preview.logoFallbackUrl, emoji: preview.emoji, color: preview.color }
    : EMPTY_PREVIEW;

  const total = treats.reduce((sum, t) => sum + t.quantity, 0);

  function toggleShare(id) {
    setShareWith((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }

  async function onAdd(e) {
    e?.preventDefault?.();
    const clean = name.trim();
    if (!clean || adding) return;
    setAdding(true);
    try {
      const treat = await addTreat({ name: clean, quantity: qty, sharedWith: shareWith });
      haptics.success();
      toast({ title: 'Added to the stash', description: `${treat.emoji} ${treat.name} · ${treat.quantity}` });
      setName('');
      setQty(1);
      setShareWith([]);
      setPreview(null);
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
              <div className="flex items-center gap-3">
                <span className="relative">
                  <TreatLogo treat={previewTreat} size={46} />
                  {previewing && (
                    <span className="absolute -bottom-1 -right-1 grid size-5 place-items-center rounded-full bg-surface ring-1 ring-black/5">
                      <Loader2 size={12} className="animate-spin text-ink-3" />
                    </span>
                  )}
                </span>
                <Input
                  aria-label="Treat name"
                  placeholder="KitKat Mini, Dairy Milk Silk…"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="flex-1"
                />
              </div>

              {preview?.brand && (
                <p className="newq mt-2 px-1 text-[12px] text-ink-3">
                  Looks like <span className="text-ink">{preview.brand}</span> {preview.emoji}
                </p>
              )}

              {/* share-with picker — only when you have friends to share with */}
              {friends.length > 0 && (
                <div className="mt-3">
                  <p className="newq mb-1.5 px-1 text-[12px] text-ink-3">
                    Share with{' '}
                    {shareWith.length > 0 && <span className="text-ink">· {shareWith.length}</span>}
                  </p>
                  <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
                    {friends.map((f) => (
                      <PersonChip
                        key={f.id}
                        person={f}
                        selected={shareWith.includes(f.id)}
                        onClick={() => toggleShare(f.id)}
                      />
                    ))}
                  </div>
                </div>
              )}

              <div className="mt-3 flex items-center justify-between gap-3">
                <span className="flex items-center gap-2">
                  <span className="newq text-[12.5px] text-ink-3">How many</span>
                  <Stepper value={qty} onChange={setQty} min={1} max={9999} label="quantity" />
                </span>
                <Button type="submit" size="md" icon={Plus} loading={adding} disabled={!name.trim()}>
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
                    const isOwner = !treat.owner || treat.owner === me?.id;
                    const owner = peopleById.get(treat.owner);
                    const sharedPeople = (treat.sharedWith || [])
                      .map((id) => peopleById.get(id))
                      .filter(Boolean);
                    return (
                      <motion.li
                        key={treat.id}
                        layout
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.96 }}
                        transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
                        className={`flex items-center gap-2.5 rounded-[18px] bg-surface-2 p-3 ${out ? 'opacity-70' : ''}`}
                      >
                        <button
                          type="button"
                          onClick={() => setHistoryId(treat.id)}
                          aria-label={`Who took ${treat.name}`}
                          className="tap flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                        <TreatLogo treat={treat} />
                        <span className="min-w-0 flex-1">
                          <span className="newq block truncate text-[14.5px] text-ink">{treat.name}</span>
                          <span className={`num block text-[12px] ${leftTone(treat.quantity)}`}>
                            {out ? 'Out of stock' : `${treat.quantity} left`}
                            {treat.brand ? <span className="newq text-ink-3"> · {treat.brand}</span> : null}
                          </span>

                          {!isOwner && owner ? (
                            <span className="mt-1 flex items-center gap-1.5">
                              <Avatar person={owner} size="xs" />
                              <span className="newq text-[11.5px] text-ink-3">from {firstName(owner.name)}</span>
                            </span>
                          ) : isOwner && sharedPeople.length > 0 ? (
                            <span className="mt-1 flex items-center gap-1.5">
                              <AvatarStack people={sharedPeople} size="xs" max={3} />
                              <span className="newq text-[11.5px] text-ink-3">
                                shared with {sharedPeople.length}
                              </span>
                            </span>
                          ) : null}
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

                        {isOwner && (
                          <button
                            type="button"
                            onClick={() => setEditing(treat)}
                            aria-label={`Edit or remove ${treat.name}`}
                            className="tap grid size-9 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-surface-3 hover:text-ink"
                          >
                            <MoreHorizontal size={18} strokeWidth={2.2} />
                          </button>
                        )}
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
        friends={friends}
        onClose={() => setEditing(null)}
        onSave={updateTreat}
        onDelete={deleteTreat}
      />

      <TreatHistorySheet
        treat={treats.find((t) => t.id === historyId) || null}
        me={me}
        peopleById={peopleById}
        onClose={() => setHistoryId(null)}
      />
    </>
  );
}

/** Tap a treat to see who took one and exactly when, newest first. */
function TreatHistorySheet({ treat, me, peopleById, onClose }) {
  const takes = treat ? [...(treat.takes || [])].reverse() : [];

  return (
    <Sheet open={!!treat} onClose={onClose} size="md">
      {treat && (
        <div className="space-y-5">
          <div className="flex items-center gap-3">
            <TreatLogo treat={treat} size={52} />
            <SheetHeader
              title={treat.name}
              subtitle={`${treat.quantity} left · taken ${treat.takenCount || 0}×`}
              className="flex-1"
            />
          </div>

          <div>
            <GroupLabel>Who took one</GroupLabel>
            {takes.length === 0 ? (
              <div className="rounded-[18px] bg-surface-2 px-5 py-9 text-center">
                <span className="mx-auto mb-2.5 grid size-11 place-items-center rounded-full bg-surface-3 text-ink-3">
                  <Cookie size={20} strokeWidth={2} />
                </span>
                <p className="newq text-[13.5px] text-ink">No one's taken one yet</p>
                <p className="newq mt-1 text-[12px] text-ink-3">Tap “Took one” when you grab a treat.</p>
              </div>
            ) : (
              <ul className="space-y-1.5">
                {takes.map((t, i) => {
                  const person = (t.user && peopleById.get(t.user)) || {
                    id: t.user || `taker-${i}`,
                    name: t.name || 'Someone',
                  };
                  const isMe = me && t.user === me.id;
                  return (
                    <li
                      key={`${t.user || 'x'}-${t.at}-${i}`}
                      className="flex items-center gap-3 rounded-2xl bg-surface-2 p-2.5"
                    >
                      <Avatar person={person} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="newq truncate text-[13.5px] text-ink">
                          {isMe ? 'You' : person.name} <span className="text-ink-3">took one</span>
                        </p>
                        <p className="num text-[11.5px] text-ink-3">{takenAt(t.at)}</p>
                      </div>
                      <span className="newq shrink-0 text-[11.5px] text-ink-3">{relativeTime(t.at)}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </Sheet>
  );
}

/** A small editor for one treat: rename, correct the count, reshare, or remove. */
function EditTreatSheet({ treat, friends, onClose, onSave, onDelete }) {
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [qty, setQty] = useState(0);
  const [shareWith, setShareWith] = useState([]);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);

  const [seen, setSeen] = useState(null);
  if (treat && treat.id !== seen) {
    setSeen(treat.id);
    setName(treat.name);
    setQty(treat.quantity);
    setShareWith(treat.sharedWith || []);
    setConfirm(false);
  }
  if (!treat && seen !== null) setSeen(null);

  function toggleShare(id) {
    setShareWith((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }

  function sameShare(a, b) {
    return a.length === b.length && [...a].sort().join() === [...b].sort().join();
  }

  async function save() {
    const clean = name.trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      const patch = { quantity: qty };
      if (clean !== treat.name) patch.name = clean;
      if (!sameShare(shareWith, treat.sharedWith || [])) patch.sharedWith = shareWith;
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
            <SheetHeader title="Edit treat" subtitle={treat.brand || 'Rename, restock, share or remove'} className="flex-1" />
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

          {friends.length > 0 && (
            <div>
              <GroupLabel
                action={
                  <span className="newq flex items-center gap-1 text-[12px] text-ink-3">
                    <Users size={13} /> {shareWith.length}
                  </span>
                }
              >
                Shared with
              </GroupLabel>
              <div className="space-y-1.5">
                {friends.map((f) => (
                  <PersonToggle
                    key={f.id}
                    person={f}
                    selected={shareWith.includes(f.id)}
                    onToggle={toggleShare}
                    subtitle={shareWith.includes(f.id) ? 'Can see it and take one' : undefined}
                  />
                ))}
              </div>
            </div>
          )}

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
