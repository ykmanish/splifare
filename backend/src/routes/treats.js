const express = require('express');
const { Treat } = require('../models');
const { requireAuth, asyncHandler } = require('../middleware/auth');
const { HttpError } = require('../middleware/error');
const { notify, logActivity } = require('../utils/feed');
const { identifyTreat } = require('../utils/treats');
const { emitSync } = require('../realtime');

const router = express.Router();
router.use(requireAuth);

/** Treats are a personal stash — a whole-number count, never negative. */
const qty = (value) => Math.max(0, Math.min(100000, Math.round(Number(value) || 0)));

/** Pull the one treat that belongs to this caller, or 404. */
async function mine(id, userId) {
  const treat = await Treat.findOne({ _id: id, owner: userId });
  if (!treat) throw new HttpError(404, 'That treat is not in your stash');
  return treat;
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const treats = await Treat.find({ owner: req.userId }).sort({ createdAt: -1 });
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

    const treat = await Treat.create({
      owner: req.userId,
      name: id.cleanName || name,
      brand: id.brand || '',
      emoji: id.emoji || '🍫',
      color: id.color || '#7a4b2b',
      logoUrl: id.logoUrl || '',
      logoFallbackUrl: id.logoFallbackUrl || '',
      quantity: qty(req.body.quantity),
    });

    emitSync([req.userId], ['treats']);
    res.status(201).json({ treat: treat.toJSON() });
  }),
);

router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const treat = await mine(req.params.id, req.userId);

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

    await treat.save();
    emitSync([req.userId], ['treats']);
    res.json({ treat: treat.toJSON() });
  }),
);

/**
 * Take one to eat: drop the count by one and let friends know.
 *
 * The notification is the point — a shared stash means the others should know
 * the box is going down. Friends only; a treat is personal, so nobody else can
 * see the stash itself, just the heads-up and the activity line.
 */
router.post(
  '/:id/take',
  asyncHandler(async (req, res) => {
    const treat = await mine(req.params.id, req.userId);
    if (treat.quantity <= 0) throw new HttpError(409, 'There are none of those left');

    treat.quantity -= 1;
    treat.takenCount += 1;
    treat.lastTakenAt = new Date();
    await treat.save();

    const left = treat.quantity;
    const friends = (req.user.friends || []).map(String);
    const leftText = left === 0 ? 'that was the last one' : `${left} left`;

    if (friends.length) {
      await notify({
        recipients: friends,
        actor: req.userId,
        type: 'treat_taken',
        title: `${req.user.name} grabbed a treat`,
        body: `${treat.emoji} ${treat.name} — ${leftText}`,
        entityType: 'treat',
        entityId: String(treat._id),
      });
    }

    await logActivity({
      audience: [req.userId, ...friends],
      actor: req.userId,
      type: 'treat_taken',
      text: `**${req.user.name}** took **${treat.name}** ${treat.emoji} · ${leftText}`,
      entityType: 'treat',
      entityId: String(treat._id),
    });

    emitSync([req.userId], ['treats']);
    res.json({ treat: treat.toJSON() });
  }),
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const treat = await mine(req.params.id, req.userId);
    await treat.deleteOne();
    emitSync([req.userId], ['treats']);
    res.json({ ok: true });
  }),
);

module.exports = router;
