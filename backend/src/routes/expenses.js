const express = require('express');
const { Expense, Group } = require('../models');
const { requireAuth, asyncHandler } = require('../middleware/auth');
const { HttpError } = require('../middleware/error');
const { round2, allocate, splitsBalance, formatMoney } = require('../utils/money');
const { notify, logActivity } = require('../utils/feed');
const { assertReachable } = require('../utils/people');
const { emitSync } = require('../realtime');

const router = express.Router();
router.use(requireAuth);

/** Normalise {userId, amount} | {user, amount} into model shape. */
const toShares = (rows = []) =>
  rows
    .map((r) => ({ user: String(r.user || r.userId), amount: round2(r.amount) }))
    .filter((r) => r.user && r.user !== 'undefined');

const toItems = (rows = []) =>
  rows
    .map((r) => {
      const owner = r.owner ?? r.ownerId ?? null;
      return {
        name: String(r.name || '').trim(),
        price: round2(r.price),
        owner: owner && String(owner) !== 'undefined' ? String(owner) : null,
      };
    })
    .filter((r) => r.name && r.price > 0);

/**
 * Per-person split derived from item ownership.
 *
 * Each item assigned to someone counts entirely towards that person; the rest
 * ("common") is split evenly across everyone on the expense. `participantIds`
 * is the set the common part is shared between — an owner who is not among them
 * falls back to common, so a stale assignment can never send money to someone
 * the expense is not even split with. Common cents are handed out by the same
 * largest-remainder method as everywhere else, so the parts sum back exactly.
 */
function deriveItemSplits(items, participantIds) {
  const ids = [...new Set((participantIds || []).map(String))].filter(Boolean);
  if (!ids.length) return [];

  const totals = new Map(ids.map((id) => [id, 0]));
  let common = 0;

  for (const item of items) {
    const price = round2(item.price);
    if (price <= 0) continue;
    const owner = item.owner ? String(item.owner) : null;
    if (owner && totals.has(owner)) {
      totals.set(owner, round2(totals.get(owner) + price));
    } else {
      common = round2(common + price);
    }
  }

  if (common > 0) {
    const parts = allocate(common, ids.map(() => 1));
    ids.forEach((id, i) => totals.set(id, round2(totals.get(id) + parts[i])));
  }

  return ids.map((id) => ({ user: id, amount: round2(totals.get(id) || 0) }));
}

/**
 * Only whoever entered an expense may change or remove it.
 *
 * Being a participant is not enough: everyone on a split can see it, but a
 * flatmate silently editing the rent you recorded — or deleting it — is a
 * balance changing under you with no trace of who did it.
 *
 * Expenses written before `createdBy` existed fall back to the old rule, so a
 * legacy row cannot become uneditable by anyone.
 */
function assertOwner(expense, userId, verb) {
  if (!expense.createdBy) {
    if (!expense.participants.some((p) => String(p) === String(userId))) {
      throw new HttpError(403, 'You are not part of this expense');
    }
    return;
  }
  if (String(expense.createdBy) !== String(userId)) {
    throw new HttpError(403, `Only the person who added this expense can ${verb} it`);
  }
}

function validate(body) {
  const amount = round2(body.amount);
  if (!(amount > 0)) throw new HttpError(400, 'Enter an amount above zero');

  const description = String(body.description || '').trim();
  if (!description) throw new HttpError(400, 'Give the expense a name');

  const paidBy = toShares(body.paidBy);
  let splits = toShares(body.splits);
  if (!paidBy.length) throw new HttpError(400, 'Say who paid');
  if (!splits.length) throw new HttpError(400, 'Pick at least one person to split with');

  if (!splitsBalance(amount, paidBy)) {
    throw new HttpError(422, 'Payments do not add up to the total');
  }

  const items = toItems(body.items);
  if (Array.isArray(body.items) && body.items.length && !items.length) {
    throw new HttpError(400, 'Add at least one item with a name and price');
  }

  if (items.length) {
    const itemTotal = round2(items.reduce((sum, item) => sum + item.price, 0));
    if (Math.abs(itemTotal - amount) > 0.01) {
      throw new HttpError(422, 'Item prices do not add up to the total');
    }
  }

  const splitMode = body.splitMode || 'equal';

  // When the expense is itemised, item ownership — not whatever amounts the
  // client happened to send — is the source of truth for the split. The people
  // the common part is shared between are exactly those the client put on the
  // split, so a person who owns nothing still shows up (carrying their share of
  // the common items, or zero).
  if (splitMode === 'items' && items.length) {
    splits = deriveItemSplits(
      items,
      splits.map((s) => s.user),
    );
  }

  if (!splits.length) throw new HttpError(400, 'Pick at least one person to split with');
  if (!splitsBalance(amount, splits)) {
    throw new HttpError(422, 'The split does not add up to the total');
  }

  return { amount, description, paidBy, splits, items, splitMode };
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const query = { participants: req.userId };
    if (req.query.group) query.group = req.query.group;
    if (req.query.with) query.participants = { $all: [req.userId, req.query.with] };

    const limit = Math.min(Number(req.query.limit) || 200, 500);
    const expenses = await Expense.find(query).sort({ date: -1, createdAt: -1 }).limit(limit);

    res.json({ expenses: expenses.map((e) => e.toJSON()) });
  }),
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const { amount, description, paidBy, splits, items, splitMode } = validate(req.body);

    let group = null;
    if (req.body.groupId) {
      group = await Group.findById(req.body.groupId);
      if (!group) throw new HttpError(404, 'Group not found');
      if (!group.members.some((m) => String(m) === req.userId)) {
        throw new HttpError(403, 'You are not in that group');
      }
    }

    await assertReachable(
      req.user,
      [...paidBy, ...splits].map((s) => s.user),
      'an expense',
    );

    const currency = String(req.body.currency || req.user.currency || 'INR').toUpperCase();

    const expense = await Expense.create({
      group: group?._id || null,
      description,
      amount,
      currency,
      category: req.body.category || 'other',
      paidBy,
      splits,
      splitMode,
      date: req.body.date ? new Date(req.body.date) : new Date(),
      notes: String(req.body.notes || '').trim(),
      items,
      createdBy: req.userId,
      list: req.body.listId || null,
    });

    const audience = expense.participants.map(String);
    await notify({
      recipients: audience,
      actor: req.userId,
      type: 'expense_added',
      title: `${req.user.name} added an expense`,
      body: `“${description}” · ${formatMoney(amount, currency)}${group ? ` in ${group.name}` : ''}`,
      entityType: group ? 'group' : 'expense',
      entityId: String(group?._id || expense._id),
    });
    await logActivity({
      audience,
      actor: req.userId,
      type: 'expense_added',
      text: group
        ? `**${req.user.name}** added **${description}** in **${group.name}**`
        : `**${req.user.name}** added **${description}**`,
      amount,
      currency,
      entityType: group ? 'group' : 'expense',
      entityId: String(group?._id || expense._id),
    });

    emitSync(audience, ['expenses']);

    res.status(201).json({ expense: expense.toJSON() });
  }),
);

router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const expense = await Expense.findById(req.params.id);
    if (!expense) throw new HttpError(404, 'Expense not found');
    assertOwner(expense, req.userId, 'edit');

    const { amount, description, paidBy, splits, items, splitMode } = validate({
      amount: req.body.amount ?? expense.amount,
      description: req.body.description ?? expense.description,
      paidBy: req.body.paidBy ?? expense.paidBy,
      splits: req.body.splits ?? expense.splits,
      items: req.body.items ?? expense.items,
      splitMode: req.body.splitMode ?? expense.splitMode,
    });

    // Only newly-named people are gated. Someone already on the expense who
    // has since left the group stays editable — otherwise a stale membership
    // would freeze an expense nobody can correct.
    const already = new Set(expense.participants.map(String));
    await assertReachable(
      req.user,
      [...paidBy, ...splits].map((s) => s.user).filter((u) => !already.has(String(u))),
      'an expense',
    );

    Object.assign(expense, {
      amount,
      description,
      paidBy,
      splits,
      group: req.body.groupId !== undefined ? req.body.groupId || null : expense.group,
      category: req.body.category ?? expense.category,
      splitMode,
      date: req.body.date ? new Date(req.body.date) : expense.date,
      notes: req.body.notes !== undefined ? String(req.body.notes).trim() : expense.notes,
      items,
    });

    await expense.save();

    await notify({
      recipients: expense.participants.map(String),
      actor: req.userId,
      type: 'expense_updated',
      title: `${req.user.name} edited an expense`,
      body: `“${description}” is now ${formatMoney(amount, expense.currency)}`,
      entityType: 'expense',
      entityId: String(expense._id),
    });

    emitSync(expense.participants.map(String), ['expenses']);

    res.json({ expense: expense.toJSON() });
  }),
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const expense = await Expense.findById(req.params.id);
    if (!expense) throw new HttpError(404, 'Expense not found');
    assertOwner(expense, req.userId, 'delete');

    const audience = expense.participants.map(String);
    const { description, amount, currency } = expense;
    await expense.deleteOne();

    await logActivity({
      audience,
      actor: req.userId,
      type: 'expense_deleted',
      text: `**${req.user.name}** deleted **${description}**`,
      amount,
      currency,
      entityType: 'expense',
      entityId: String(req.params.id),
    });

    emitSync(audience, ['expenses']);

    res.json({ ok: true });
  }),
);

module.exports = router;
