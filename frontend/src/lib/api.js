/**
 * Thin API client. Also normalises server shapes (`_id` refs, `members`,
 * `paidBy[].user`) into the flatter shapes the components already speak
 * (`id`, `memberIds`, `paidBy[].userId`), so screens need no changes.
 */

const BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api';
const TOKEN_KEY = 'splitta.token';

export class ApiError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const getToken = () => {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
};

export const setToken = (t) => {
  try {
    if (t) localStorage.setItem(TOKEN_KEY, t);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode */
  }
};

async function request(path, { method = 'GET', body, auth = true } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth) {
    const t = getToken();
    if (t) headers.Authorization = `Bearer ${t}`;
  }

  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the server — is the API running?');
  }

  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = {};
  }

  if (!res.ok) {
    throw new ApiError(res.status, data.error || `Request failed (${res.status})`, data.details);
  }
  return data;
}

const get = (p) => request(p);
const post = (p, body, opts) => request(p, { method: 'POST', body, ...opts });
const patch = (p, body) => request(p, { method: 'PATCH', body });
const del = (p) => request(p, { method: 'DELETE' });

/* ================================================================
   NORMALISERS  — server shape → client shape
   ================================================================ */

const id = (v) => (v && typeof v === 'object' ? String(v.id || v._id) : v ? String(v) : null);
const ids = (arr) => (arr || []).map(id).filter(Boolean);

export const normUser = (u) =>
  u && {
    id: id(u),
    name: u.name,
    email: u.email || '',
    phone: u.phone || '',
    currency: u.currency || 'INR',
    theme: u.theme || 'system',
    avatarSeed: u.avatarSeed || '',
    avatarStyle: u.avatarStyle || 'adventurer',
    avatarBg: u.avatarBg || '',
    /** Chosen handle, e.g. `manish`. Blank until they set one. */
    username: u.username || '',
    /**
     * A closed account. The row survives so history still resolves and a
     * balance with them stays settleable, but they are nobody you can add
     * to anything new.
     */
    deleted: u.deleted === true,
    /** Shareable handle — only ever sent for your own account. */
    code: u.code || '',
    /** UPI address. Present for yourself and for confirmed friends; the
        server blanks it for people you only share a group with. */
    upiId: u.upiId || '',
    /**
     * Confirmed friend, versus someone visible only because you share a
     * group. Non-friends stay out of every picker. `/auth/me` does not send
     * the flag, so it defaults to true and never hides you from yourself.
     */
    isFriend: u.isFriend !== false,
  };

export const normGroup = (g) =>
  g && {
    id: id(g),
    name: g.name,
    emoji: g.emoji,
    type: g.type,
    memberIds: ids(g.members),
    code: g.code || '',
    createdBy: id(g.createdBy),
    createdAt: g.createdAt,
  };

const normShares = (rows) =>
  (rows || []).map((r) => ({ userId: id(r.user), amount: Number(r.amount) || 0 }));

export const normExpense = (e) =>
  e && {
    id: id(e),
    groupId: id(e.group),
    description: e.description,
    amount: Number(e.amount) || 0,
    currency: e.currency,
    category: e.category,
    paidBy: normShares(e.paidBy),
    splits: normShares(e.splits),
    splitMode: e.splitMode,
    date: e.date,
    notes: e.notes || '',
    items: (e.items || []).map((i) => ({
      id: id(i),
      name: i.name,
      price: Number(i.price) || 0,
      owner: id(i.owner),
    })),
    createdBy: id(e.createdBy),
    listId: id(e.list),
    recurringId: id(e.recurring),
    createdAt: e.createdAt,
  };

export const normTreat = (t) =>
  t && {
    id: id(t),
    owner: t.owner ? String(t.owner) : '',
    sharedWith: Array.isArray(t.sharedWith) ? t.sharedWith.map(String) : [],
    name: t.name,
    brand: t.brand || '',
    emoji: t.emoji || '🍫',
    color: t.color || '#7a4b2b',
    logoUrl: t.logoUrl || '',
    logoFallbackUrl: t.logoFallbackUrl || '',
    quantity: Number(t.quantity) || 0,
    takenCount: Number(t.takenCount) || 0,
    lastTakenAt: t.lastTakenAt || null,
    takes: Array.isArray(t.takes)
      ? t.takes
          .map((x) => ({ user: x.user ? String(x.user) : '', name: x.name || '', at: x.at }))
          .filter((x) => x.at)
      : [],
    createdAt: t.createdAt,
  };

export const normSettlement = (s) =>
  s && {
    id: id(s),
    fromUserId: id(s.from),
    toUserId: id(s.to),
    amount: Number(s.amount) || 0,
    currency: s.currency || 'INR',
    groupId: id(s.group),
    note: s.note || '',
    date: s.date,
  };

export const normList = (l) =>
  l && {
    id: id(l),
    name: l.name,
    emoji: l.emoji,
    groupId: id(l.group),
    memberIds: ids(l.members),
    status: l.status,
    store: l.store || '',
    budget: l.budget ?? null,
    createdBy: id(l.createdBy),
    createdAt: l.createdAt,
    completedAt: l.completedAt,
    expenseId: id(l.expense),
    items: (l.items || []).map((i) => ({
      id: id(i),
      name: i.name,
      qty: i.qty,
      unit: i.unit,
      aisle: i.aisle,
      note: i.note || '',
      addedBy: id(i.addedBy),
      checked: !!i.checked,
      price: i.price ?? null,
      splitWith: ids(i.splitWith),
    })),
  };

export const normFriendRequest = (r) =>
  r && {
    id: id(r),
    status: r.status,
    fromId: id(r.fromId ?? r.from),
    toId: id(r.toId ?? r.to),
    person: normUser(r.person),
    createdAt: r.createdAt,
  };

export const normNotification = (n) =>
  n && {
    id: id(n),
    type: n.type,
    title: n.title,
    body: n.body || '',
    actorId: id(n.actor),
    entityType: n.entityType,
    entityId: n.entityId,
    read: !!n.read,
    createdAt: n.createdAt,
  };

export const normActivity = (a) =>
  a && {
    id: id(a),
    type: a.type,
    text: a.text,
    amount: a.amount ?? null,
    currency: a.currency || null,
    actorId: id(a.actor),
    entityType: a.entityType,
    entityId: a.entityId,
    createdAt: a.createdAt,
  };

export const normGroupMessage = (m) =>
  m && {
    id: id(m),
    groupId: id(m.group),
    expenseId: id(m.expense),
    authorId: id(m.author),
    text: m.text || '',
    reactions: (m.reactions || []).map((r) => ({ emoji: r.emoji, userId: id(r.user) })),
    createdAt: m.createdAt,
  };

export const normRecurring = (r) =>
  r && {
    id: id(r),
    groupId: id(r.group),
    title: r.title,
    amount: Number(r.amount) || 0,
    currency: r.currency || 'INR',
    category: r.category || 'other',
    frequency: r.frequency || 'monthly',
    nextDate: r.nextDate,
    anchorDay: r.anchorDay || null,
    autoPost: r.autoPost !== false,
    payerId: id(r.payer),
    splitWith: ids(r.splitWith),
    lastPostedAt: r.lastPostedAt || null,
    postedCount: Number(r.postedCount) || 0,
    active: r.active !== false,
    createdBy: id(r.createdBy),
  };

export const normSplitRequest = (r) =>
  r && {
    id: id(r),
    groupId: id(r.group),
    type: r.type || 'add_bill',
    title: r.title,
    details: r.details || '',
    requesterId: id(r.requester),
    assigneeId: id(r.assignee),
    expenseId: id(r.expense),
    resolvedExpenseId: id(r.resolvedExpense),
    status: r.status || 'open',
    respondedAt: r.respondedAt || null,
    closedById: id(r.closedBy),
    createdAt: r.createdAt,
  };

export const normSavedPlace = (p) =>
  p && {
    id: id(p),
    groupId: id(p.group),
    name: p.name,
    kind: p.kind || 'place',
    category: p.category || 'other',
    note: p.note || '',
    typicalAmount: Number(p.typicalAmount) || 0,
    currency: p.currency || 'INR',
    mapsPlaceId: p.mapsPlaceId || '',
    address: p.address || '',
    lat: p.lat ?? null,
    lng: p.lng ?? null,
    mapsUrl: p.mapsUrl || '',
    createdBy: id(p.createdBy),
    createdAt: p.createdAt,
  };

export const normMemory = (m) =>
  m && {
    id: id(m),
    groupId: id(m.group),
    expenseId: id(m.expense),
    authorId: id(m.author),
    title: m.title || '',
    note: m.note || '',
    place: m.place || '',
    photo: m.photo || '',
    date: m.date,
    createdAt: m.createdAt,
  };

/* ================================================================
   ENDPOINTS
   ================================================================ */

export const api = {
  /* auth */
  register: (body) => post('/auth/register', body, { auth: false }),
  login: (body) => post('/auth/login', body, { auth: false }),
  me: () => get('/auth/me'),
  updateProfile: (body) => patch('/auth/me', body),
  // Not the shared `del` helper: this one carries a body.
  deleteAccount: (body) => request('/auth/me', { method: 'DELETE', body }),
  changePassword: (body) => post('/auth/password', body),

  /** The build the server is running. Public — it is only an id. */
  version: () => get('/version', { auth: false }),

  /* nudges */
  reminders: () => get('/reminders'),
  sendReminder: (body) => post('/reminders', body),

  /* receipt scanning */
  scanStatus: () => get('/scan/status'),
  scanReceipt: (body) => post('/scan/receipt', body),

  /* people */
  people: () => get('/friends'),
  removeFriend: (pid) => del(`/friends/${pid}`),

  /* friend requests */
  friendRequests: () => get('/friends/requests'),
  sendFriendRequest: (query) => post('/friends/requests', { query }),
  acceptFriendRequest: (rid) => post(`/friends/requests/${rid}/accept`),
  declineFriendRequest: (rid) => post(`/friends/requests/${rid}/decline`),
  cancelFriendRequest: (rid) => del(`/friends/requests/${rid}`),

  /* groups */
  groups: () => get('/groups'),
  createGroup: (body) => post('/groups', body),
  updateGroup: (gid, body) => patch(`/groups/${gid}`, body),
  deleteGroup: (gid) => del(`/groups/${gid}`),

  /* room codes */
  groupByCode: (code) => get(`/groups/code/${encodeURIComponent(code)}`),
  joinGroup: (code) => post('/groups/join', { code }),
  leaveGroup: (gid) => post(`/groups/${gid}/leave`),
  rotateGroupCode: (gid) => post(`/groups/${gid}/code`),
  /* group engagement — chat, recurring bills, requests, places, memories */
  groupEngagement: (gid) => get(`/groups/${gid}/engagement`),
  engagementSummary: () => get('/engagement/summary'),
  groupMessages: (gid, params = '') => get(`/groups/${gid}/messages${params}`),
  createGroupMessage: (gid, body) => post(`/groups/${gid}/messages`, body),
  reactToMessage: (gid, mid, emoji) => post(`/groups/${gid}/messages/${mid}/react`, { emoji }),
  deleteGroupMessage: (gid, mid) => del(`/groups/${gid}/messages/${mid}`),
  createRecurring: (gid, body) => post(`/groups/${gid}/recurring`, body),
  updateRecurring: (gid, rid, body) => patch(`/groups/${gid}/recurring/${rid}`, body),
  skipRecurring: (gid, rid) => post(`/groups/${gid}/recurring/${rid}/skip`),
  deleteRecurring: (gid, rid) => del(`/groups/${gid}/recurring/${rid}`),
  createSplitRequest: (gid, body) => post(`/groups/${gid}/requests`, body),
  updateSplitRequest: (gid, rid, body) => patch(`/groups/${gid}/requests/${rid}`, body),
  deleteSplitRequest: (gid, rid) => del(`/groups/${gid}/requests/${rid}`),
  createSavedPlace: (gid, body) => post(`/groups/${gid}/places`, body),
  updateSavedPlace: (gid, pid, body) => patch(`/groups/${gid}/places/${pid}`, body),
  deleteSavedPlace: (gid, pid) => del(`/groups/${gid}/places/${pid}`),
  createMemory: (gid, body) => post(`/groups/${gid}/memories`, body),
  deleteMemory: (gid, mid) => del(`/groups/${gid}/memories/${mid}`),
  markBadgesSeen: (gid, badges) => post(`/groups/${gid}/badges/seen`, { badges }),

  /* expenses */
  expenses: (params = '') => get(`/expenses${params}`),
  createExpense: (body) => post('/expenses', body),
  updateExpense: (eid, body) => patch(`/expenses/${eid}`, body),
  deleteExpense: (eid) => del(`/expenses/${eid}`),

  /* treats — personal snack stash */
  treats: () => get('/treats'),
  identifyTreat: (name) => post('/treats/identify', { name }),
  createTreat: (body) => post('/treats', body),
  updateTreat: (tid, body) => patch(`/treats/${tid}`, body),
  takeTreat: (tid) => post(`/treats/${tid}/take`),
  deleteTreat: (tid) => del(`/treats/${tid}`),

  /* settlements */
  settlements: () => get('/settlements'),
  createSettlement: (body) => post('/settlements', body),
  deleteSettlement: (sid) => del(`/settlements/${sid}`),

  /* lists */
  lists: () => get('/lists'),
  createList: (body) => post('/lists', body),
  updateList: (lid, body) => patch(`/lists/${lid}`, body),
  deleteList: (lid) => del(`/lists/${lid}`),
  addItem: (lid, body) => post(`/lists/${lid}/items`, body),
  updateItem: (lid, iid, body) => patch(`/lists/${lid}/items/${iid}`, body),
  deleteItem: (lid, iid) => del(`/lists/${lid}/items/${iid}`),
  checkout: (lid, body) => post(`/lists/${lid}/checkout`, body),

  /* feed */
  notifications: () => get('/notifications'),
  readNotification: (nid) => patch(`/notifications/${nid}/read`),
  readAllNotifications: () => post('/notifications/read-all'),
  clearNotifications: () => del('/notifications'),
  activity: () => get('/activity'),

  /* exchange rates */
  rates: (base) => get(`/rates${base ? `?base=${encodeURIComponent(base)}` : ''}`),

  /* web push */
  pushKey: () => get('/push/key'),
  pushSubscribe: (subscription) => post('/push/subscribe', subscription),
  pushUnsubscribe: (endpoint) => post('/push/unsubscribe', { endpoint }),
  pushTest: () => post('/push/test'),

  health: () => request('/health', { auth: false }),
};
