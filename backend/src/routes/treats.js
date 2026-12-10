const express = require('express');
const { Treat } = require('../models');
const { requireAuth, asyncHandler } = require('../middleware/auth');
const { HttpError } = require('../middleware/error');
const { notify, logActivity } = require('../utils/feed');
const { identifyTreat } = require('../utils/treats');
const { emitSync } = require('../realtime');

const router = express.Router();
router.use(requireAuth);

/** A whole-number count, never negative. */
const qty = (value) => Math.max(0, Math.min(100000, Math.round(Number(value) || 0)));

/**
 * The friends a treat may be shared with: confirmed friends of the owner only,
 * de-duplicated, never the owner themselves. Anything else in the list — a
 * stranger's id, a stale id — is quietly dropped, so sharing a stash can never
 * leak it to someone you are not actually friends with.
 */
const shareIds = (list, user) => {
  const friends = new Set((user.friends || []).map(String));
  const self = String(user._id);
  const seen = new Set();
  const out = [];
  for (const v of Array.isArray(list) ? list : []) {
    const s = String(v);
    if (friends.has(s) && s !== self && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
};

/** Everyone on a stash: the owner and every friend it is shared with. */
const participants = (treat) => [String(treat.owner), ...(treat.sharedWith || []).map(String)];

/** The one treat this caller owns, or 404 — used for manage (edit/reshare/delete). */
async function mine(id, userId) {
  const treat = await Treat.findOne({ _id: id, owner: userId });
  if (!treat) throw new HttpError(404, 'That treat is not in your stash');
  return treat;
}

/** The one treat this caller can see — owns it, or it is shared with them. */
async function visibleToMe(id, userId) {
  const treat = await Treat.findOne({ _id: id, $or: [{ owner: userId }, { sharedWith: userId }] });
  if (!treat) throw new HttpError(404, 'That treat is not in your stash');
  return treat;
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const treats = await Treat.find({
      $or: [{ owner: req.userId }, { sharedWith: req.userId }],
    }).sort({ createdAt: -1 });
    res.json({ treats: treats.map((t) => t.toJSON()) });
  }),
);

/**
 * Preview what a name resolves to — logo, emoji, brand, colour — WITHOUT saving
 * anything. The add form calls this as the person types so the real logo shows
 * up before they commit, instead of only appearing once the item is in the list.
 */
router.post(
  '/identify',
  asyncHandler(async (req, res) => {
    const name = String(req.body.name || '').trim();
    if (!name) {
      res.json({ preview: null });
      return;
    }
    const id = await identifyTreat(name);
    res.json({
      preview: {
        name: id.cleanName || name,
        brand: id.brand || '',
        emoji: id.emoji || '🍫',
        color: id.color || '#7a4b2b',
        logoUrl: id.logoUrl || '',
        logoFallbackUrl: id.logoFallbackUrl || '',
      },
    });
  }),
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const name = String(req.body.name || '').trim();
    if (!name) throw new HttpError(400, 'Give the treat a name');

    const id = await identifyTreat(name);
    const sharedWith = shareIds(req.body.sharedWith, req.user);

    const treat = await Treat.create({
      owner: req.userId,
      sharedWith,
      name: id.cleanName || name,
      brand: id.brand || '',
      emoji: id.emoji || '🍫',
      color: id.color || '#7a4b2b',
      logoUrl: id.logoUrl || '',
      logoFallbackUrl: id.logoFallbackUrl || '',
      quantity: qty(req.body.quantity),
    });

    // Let the friends it was shared with know they are now on the stash.
    if (sharedWith.length) {
      await notify({
        recipients: sharedWith,
        actor: req.userId,
        type: 'treat_taken',
        title: `${req.user.name} shared a treat`,
        body: `${treat.emoji} ${treat.name} — you can take one too`,
        entityType: 'treat',
        entityId: String(treat._id),
      });
    }

    emitSync(participants(treat), ['treats']);
    res.status(201).json({ treat: treat.toJSON() });
  }),
);

router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const treat = await mine(req.params.id, req.userId);
    // Capture who is on the stash now, so anyone dropped by a reshare also gets
    // their list refreshed (the treat should vanish for them).
    const before = participants(treat);

    // Re-identify only when the name actually changes, so a quantity edit never
    // spends a model call or risks swapping a logo the person is happy with.
    if (req.body.name !== undefined) {
      const name = String(req.body.name).trim();
      if (!name) throw new HttpError(400, 'Give the treat a name');
      if (name !== treat.name) {
        const id = await identifyTreat(name);
        Object.assign(treat, {
          name: id.cleanName || name,
          brand: id.brand || '',
          emoji: id.emoji || '🍫',
          color: id.color || '#7a4b2b',
          logoUrl: id.logoUrl || '',
          logoFallbackUrl: id.logoFallbackUrl || '',
        });
      }
    }

    if (req.body.quantity !== undefined) treat.quantity = qty(req.body.quantity);
    if (req.body.sharedWith !== undefined) treat.sharedWith = shareIds(req.body.sharedWith, req.user);

    await treat.save();
    emitSync([...new Set([...before, ...participants(treat)])], ['treats']);
    res.json({ treat: treat.toJSON() });
  }),
);

/**
 * Take one to eat: drop the count by one and let the rest of the stash know.
 *
 * Anyone on the stash — the owner or a friend it is shared with — can take one.
 * The notification is the point: everyone else on the stash should know the box
 * is going down. People not on the stash see nothing; it is not theirs.
 */
router.post(
  '/:id/take',
  asyncHandler(async (req, res) => {
    const treat = await visibleToMe(req.params.id, req.userId);
    if (treat.quantity <= 0) throw new HttpError(409, 'There are none of those left');

    treat.quantity -= 1;
    treat.takenCount += 1;
    treat.lastTakenAt = new Date();
    // Record who took one and when, keeping only the most recent entries.
    treat.takes.push({ user: req.userId, name: req.user.name || '', at: treat.lastTakenAt });
    if (treat.takes.length > 50) treat.takes = treat.takes.slice(-50);
    await treat.save();

    const left = treat.quantity;
    const leftText = left === 0 ? 'that was the last one' : `${left} left`;
    const everyone = participants(treat);
    const others = everyone.filter((id) => id !== String(req.userId));

    if (others.length) {
      await notify({
        recipients: others,
        actor: req.userId,
        type: 'treat_taken',
        title: `${req.user.name} grabbed a treat`,
        body: `${treat.emoji} ${treat.name} — ${leftText}`,
        entityType: 'treat',
        entityId: String(treat._id),
      });
    }

    await logActivity({
      audience: everyone,
      actor: req.userId,
      type: 'treat_taken',
      text: `**${req.user.name}** took **${treat.name}** ${treat.emoji} · ${leftText}`,
      entityType: 'treat',
      entityId: String(treat._id),
    });

    emitSync(everyone, ['treats']);
    res.json({ treat: treat.toJSON() });
  }),
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const treat = await mine(req.params.id, req.userId);
    const everyone = participants(treat);
    await treat.deleteOne();
    emitSync(everyone, ['treats']);
    res.json({ ok: true });
  }),
);

module.exports = router;
