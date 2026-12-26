import { useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bell,
  CheckCircle2,
  Clock,
  ExternalLink,
  Hand,
  IndianRupee,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  Package,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import { Bar, BarChart, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { apiFetch, clearToken, getToken, setToken } from './api';

type NavTab = 'overview' | 'shipments' | 'conversations' | 'takeover' | 'analytics' | 'settings';

const COLORS = ['#4f46e5', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6'];

interface DashboardMetrics {
  kpis: {
    totalNdrShipments: number;
    customersContacted: number;
    resolvedConversations: number;
    rescuedShipments: number;
    rescuePercentage: number;
    avgResolutionMinutes: number;
    pendingConversations: number;
    estimatedRtoSavedInr: number;
    estimatedCostPerRescuedInr: number;
    rtoCostAssumptionInr: number;
  };
  charts: {
    byReason: Array<{ name: string; value: number }>;
    byLanguage: Array<{ name: string; value: number }>;
    byOutcome: Array<{ name: string; value: number }>;
  };
  recentActivity: Array<{ id: string; awb: string; brand: string; eventType: string; source: string; createdAt: string }>;
}

interface ShipmentItem {
  id: string;
  awb: string;
  orderId: string;
  brand: string;
  customerName: string;
  customerPhone: string;
  pincode: string;
  city: string;
  codAmount: number;
  reasonCode: string;
  ndrDate: string;
  conversationId: string | null;
  conversationState: string;
  language: string;
  resolutionStatus: string;
  humanTakeover: boolean;
}

interface ConversationSummary {
  id: string;
  awb: string;
  brand: string;
  customerName: string;
  reasonCode: string;
  state: string;
  language: string;
  humanTakeover: boolean;
  outcomeType: string | null;
  lastMessage: string;
  updatedAt: string;
}

export default function App() {
  const [token, setAuthToken] = useState<string | null>(getToken());
  const [email, setEmail] = useState('ops@dellivery.in');
  const [password, setPassword] = useState('dellivery123');
  const [loginError, setLoginError] = useState<string | null>(null);

  const [tab, setTab] = useState<NavTab>('overview');
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [shipments, setShipments] = useState<ShipmentItem[]>([]);
  const [search, setSearch] = useState('');
  const [reasonFilter, setReasonFilter] = useState('');
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [brands, setBrands] = useState<Array<{ id: string; brandName: string; agentTone: string; reminderDelayMins: number; rtoCostInr: number }>>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [selectedShipment, setSelectedShipment] = useState<{
    id: string;
    awb: string;
    brand: string;
    customerName: string;
    customerPhone: string;
    addressLine1: string;
    addressCity: string;
    pincode: string;
    tmsStatus: string;
    resolutionStatus: string;
    timelineEvents: Array<{ id: string; eventType: string; source: string; createdAt: string; metadata?: Record<string, unknown> }>;
    tmsWrites: Array<{ id: string; operationType: string; status: string; idempotencyKey: string; attempts: number }>;
  } | null>(null);
  const [activeConv, setActiveConv] = useState<ConversationSummary | null>(null);
  const [convMessages, setConvMessages] = useState<Array<{ id: string; sender: string; text: string; createdAt: string }>>([]);
  const [opReply, setOpReply] = useState('');
  const [opInternal, setOpInternal] = useState(false);

  async function openShipmentDetail(id: string) {
    const detail = await apiFetch<NonNullable<typeof selectedShipment>>(`/api/shipments/${id}`);
    setSelectedShipment(detail);
  }

  async function openConversationInspector(c: ConversationSummary) {
    setActiveConv(c);
    const msgs = await apiFetch<typeof convMessages>(`/api/conversations/${c.id}/messages`);
    setConvMessages(msgs);
  }

  async function sendOperatorMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!activeConv || !opReply.trim()) return;
    await apiFetch(`/api/conversations/${activeConv.id}/operator-message`, {
      method: 'POST',
      body: JSON.stringify({ text: opReply.trim(), internal: opInternal }),
    });
    setOpReply('');
    await openConversationInspector(activeConv);
    setStatusMsg(opInternal ? 'Internal note saved.' : 'Manual operator message sent.');
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginError(null);
    try {
      const data = await apiFetch<{ token: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setToken(data.token);
      setAuthToken(data.token);
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Login failed');
    }
  }

  async function loadAll() {
    if (!token) return;
    try {
      const [m, s, c, b] = await Promise.all([
        apiFetch<DashboardMetrics>('/api/dashboard/metrics'),
        apiFetch<{ items: ShipmentItem[] }>(`/api/shipments?search=${encodeURIComponent(search)}&reason=${encodeURIComponent(reasonFilter)}&limit=50`),
        apiFetch<ConversationSummary[]>('/api/conversations'),
        apiFetch<typeof brands>('/api/settings/brands'),
      ]);
      setMetrics(m);
      setShipments(s.items);
      setConversations(c);
      setBrands(b);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Error loading data');
    }
  }

  useEffect(() => {
    loadAll();
  }, [token, search, reasonFilter]);

  async function toggleTakeover(conv: ConversationSummary) {
    const endpoint = conv.humanTakeover
      ? `/api/conversations/${conv.id}/resume`
      : `/api/conversations/${conv.id}/takeover`;
    await apiFetch(endpoint, { method: 'POST' });
    setStatusMsg(conv.humanTakeover ? `Resumed AI for ${conv.awb}` : `Human takeover active for ${conv.awb}`);
    loadAll();
  }

  async function triggerSync() {
    setStatusMsg('Syncing NDR events from TMS sandbox…');
    try {
      const res = await apiFetch<{ synced: number }>('/api/tms/sync', { method: 'POST' });
      setStatusMsg(`Synced ${res.synced} NDR events from TMS.`);
      loadAll();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Sync failed');
    }
  }

  if (!token) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 p-4">
        <form onSubmit={handleLogin} className="w-full max-w-md rounded-2xl bg-white p-8 shadow-2xl">
          <div className="mb-6 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-600 text-white shadow">
              <Package className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-slate-900">Dellivery Rescue</h1>
              <p className="text-xs text-slate-500">AI NDR Recovery Operations Platform</p>
            </div>
          </div>

          {loginError && (
            <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {loginError}
            </div>
          )}

          <label className="block text-xs font-medium text-slate-700">Operations Email</label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 mb-4 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
          />

          <label className="block text-xs font-medium text-slate-700">Password</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 mb-6 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
          />

          <button
            type="submit"
            className="w-full rounded-lg bg-indigo-600 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-700"
          >
            Sign in to Operations Console
          </button>
          <p className="mt-4 text-center text-[11px] text-slate-400">
            Demo defaults are configured via server environment variables.
          </p>
        </form>
      </div>
    );
  }

  const navItems: Array<{ id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'shipments', label: 'NDR Shipments', icon: Package },
    { id: 'conversations', label: 'Conversations', icon: MessageSquare },
    { id: 'takeover', label: 'Human Takeover', icon: Hand },
    { id: 'analytics', label: 'Analytics', icon: BarChart3 },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const kpis = metrics?.kpis;

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Sidebar */}
      <aside className="hidden w-60 flex-col border-r border-slate-200 bg-white md:flex">
        <div className="flex items-center gap-2.5 border-b border-slate-100 px-5 py-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-white">
            <Package className="h-5 w-5" />
          </div>
          <div>
            <div className="text-sm font-bold text-slate-900">Dellivery Rescue</div>
            <div className="text-[11px] text-slate-500">NDR Command Center</div>
          </div>
        </div>
        <nav className="flex-1 space-y-1 p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                  active ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </button>
            );
          })}
        </nav>
        <div className="border-t border-slate-100 p-3">
          <button
            onClick={() => {
              clearToken();
              setAuthToken(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-600 hover:bg-rose-50 hover:text-rose-700"
          >
            <LogOut className="h-4 w-4" />
            Sign out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex flex-1 flex-col">
        {/* Top bar */}
        <header className="flex items-center justify-between border-b border-slate-200 bg-white px-6 py-3">
          <div className="flex items-center gap-3">
            <h2 className="text-base font-semibold capitalize text-slate-900">{tab.replace('-', ' ')}</h2>
            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200">
              Sandbox Ready
            </span>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={triggerSync}
              className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Sync TMS
            </button>
            <Bell className="h-4 w-4 text-slate-500" />
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-indigo-100 text-xs font-bold text-indigo-700">
              RM
            </div>
          </div>
        </header>

        {statusMsg && (
          <div className="mx-6 mt-4 rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2 text-xs text-indigo-800">
            {statusMsg}
          </div>
        )}

        <main className="flex-1 p-6">
          {/* OVERVIEW */}
          {(tab === 'overview' || tab === 'analytics') && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <KpiCard icon={Package} label="Total NDR Shipments" value={kpis?.totalNdrShipments ?? 0} tone="indigo" />
                <KpiCard icon={Users} label="Customers Contacted" value={kpis?.customersContacted ?? 0} tone="blue" />
                <KpiCard icon={CheckCircle2} label="Rescued Shipments" value={`${kpis?.rescuedShipments ?? 0} (${kpis?.rescuePercentage ?? 0}%)`} tone="emerald" />
                <KpiCard
                  icon={IndianRupee}
                  label={`Est. RTO Saved (₹${kpis?.rtoCostAssumptionInr ?? 175}/RTO)`}
                  value={`₹${(kpis?.estimatedRtoSavedInr ?? 0).toLocaleString('en-IN')}`}
                  tone="amber"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <KpiCard icon={Clock} label="Avg Resolution Time" value={`${kpis?.avgResolutionMinutes ?? 0} min`} tone="slate" />
                <KpiCard icon={Activity} label="Resolved Conversations" value={kpis?.resolvedConversations ?? 0} tone="emerald" />
                <KpiCard icon={ShieldAlert} label="Pending Conversations" value={kpis?.pendingConversations ?? 0} tone="rose" />
                <KpiCard
                  icon={IndianRupee}
                  label="Est. Cost / Rescued (₹10 cap)"
                  value={`₹${kpis?.estimatedCostPerRescuedInr ?? 0}`}
                  tone="blue"
                />
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <h3 className="mb-4 text-sm font-semibold text-slate-900">NDR Volume by Failure Reason</h3>
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={(metrics?.charts.byReason ?? []).map((d) => ({
                          ...d,
                          short: d.name.replace('CUSTOMER ', '').replace('FUTURE DELIVERY ', 'FUTURE ').replace('ADDRESS ISSUE', 'ADDRESS').replace('NOT READY', 'NR'),
                        }))}
                      >
                        <XAxis dataKey="short" interval={0} tick={{ fontSize: 10 }} />
                        <YAxis tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Bar dataKey="value" fill="#4f46e5" radius={[6, 6, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <h3 className="mb-4 text-sm font-semibold text-slate-900">Language Distribution</h3>
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie data={metrics?.charts.byLanguage ?? []} dataKey="value" nameKey="name" outerRadius={85} label>
                          {(metrics?.charts.byLanguage ?? []).map((_entry, idx) => (
                            <Cell key={idx} fill={COLORS[idx % COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <h3 className="mb-3 text-sm font-semibold text-slate-900">Recent Shipment Timeline Activity</h3>
                <div className="divide-y divide-slate-100">
                  {(metrics?.recentActivity ?? []).length === 0 ? (
                    <p className="py-4 text-xs text-slate-500">No timeline activity recorded yet. Start a conversation via the Eval API or Customer Chat.</p>
                  ) : (
                    metrics?.recentActivity.map((e) => (
                      <div key={e.id} className="flex items-center justify-between py-2.5 text-xs">
                        <div>
                          <span className="font-semibold text-slate-900">{e.awb}</span>{' '}
                          <span className="text-slate-500">({e.brand})</span> —{' '}
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px]">{e.eventType}</span>
                        </div>
                        <span className="text-slate-400">{new Date(e.createdAt).toLocaleString()}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* NDR SHIPMENTS */}
          {tab === 'shipments' && (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-3">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search AWB, Order ID, or Brand…"
                    className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-indigo-500"
                  />
                </div>
                <select
                  value={reasonFilter}
                  onChange={(e) => setReasonFilter(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700"
                >
                  <option value="">All Reasons</option>
                  <option value="CUSTOMER_NOT_REACHABLE">Not Reachable</option>
                  <option value="ADDRESS_ISSUE">Address Issue</option>
                  <option value="COD_NOT_READY">COD Not Ready</option>
                  <option value="CUSTOMER_REFUSED">Refused</option>
                  <option value="FUTURE_DELIVERY_REQUESTED">Future Delivery</option>
                </select>
              </div>

              <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-4 py-3">AWB / Order</th>
                      <th className="px-4 py-3">Brand</th>
                      <th className="px-4 py-3">Customer (Masked)</th>
                      <th className="px-4 py-3">Failure Reason</th>
                      <th className="px-4 py-3">Pincode</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Chat</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {shipments.map((s) => (
                      <tr key={s.id} onClick={() => openShipmentDetail(s.id)} className="cursor-pointer hover:bg-indigo-50/40">
                        <td className="px-4 py-3 font-medium text-slate-900">
                          <div>{s.awb}</div>
                          <div className="text-[11px] text-slate-400">{s.orderId}</div>
                        </td>
                        <td className="px-4 py-3 text-slate-700">{s.brand}</td>
                        <td className="px-4 py-3">
                          <div>{s.customerName}</div>
                          <div className="text-[11px] text-slate-400">{s.customerPhone}</div>
                        </td>
                        <td className="px-4 py-3">{s.reasonCode.replace(/_/g, ' ')}</td>
                        <td className="px-4 py-3 font-mono">{s.pincode}</td>
                        <td className="px-4 py-3">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                              s.resolutionStatus === 'RESCUED'
                                ? 'bg-emerald-50 text-emerald-700'
                                : s.resolutionStatus === 'PENDING'
                                  ? 'bg-amber-50 text-amber-700'
                                  : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {s.resolutionStatus}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          {s.conversationId ? (
                            <a
                              href={`/chat/${s.conversationId}`}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-indigo-600 hover:underline"
                            >
                              Open <ExternalLink className="h-3 w-3" />
                            </a>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* CONVERSATIONS & HUMAN TAKEOVER */}
          {(tab === 'conversations' || tab === 'takeover') && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {conversations.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 md:col-span-2">
                  No conversations yet. Create one via <code>POST /api/eval/conversations</code> to see it live here.
                </div>
              ) : (
                conversations.map((c) => (
                  <div key={c.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                    <div className="flex items-start justify-between">
                      <div>
                        <div className="text-sm font-semibold text-slate-900">
                          {c.awb} • {c.brand}
                        </div>
                        <div className="text-xs text-slate-500">
                          {c.customerName} • {c.reasonCode.replace(/_/g, ' ')} • {c.language.toUpperCase()}
                        </div>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                          c.humanTakeover ? 'bg-rose-50 text-rose-700' : 'bg-indigo-50 text-indigo-700'
                        }`}
                      >
                        {c.humanTakeover ? 'HUMAN ACTIVE' : c.state}
                      </span>
                    </div>
                    <p className="mt-3 line-clamp-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
                      {c.lastMessage || 'No messages yet'}
                    </p>
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-3">
                        <button
                          onClick={() => openConversationInspector(c)}
                          className="text-xs font-medium text-slate-700 hover:text-indigo-600 hover:underline"
                        >
                          Inspect / Reply
                        </button>
                        <a
                          href={`/chat/${c.id}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
                        >
                          Customer chat <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                      <button
                        onClick={() => toggleTakeover(c)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-medium text-white ${
                          c.humanTakeover ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-600 hover:bg-rose-700'
                        }`}
                      >
                        {c.humanTakeover ? 'Resume AI' : 'Take Over'}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* SETTINGS */}
          {tab === 'settings' && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h3 className="mb-4 text-sm font-semibold text-slate-900">Brand Configuration</h3>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                {brands.map((b) => (
                  <div key={b.id} className="rounded-xl border border-slate-200 p-4">
                    <div className="text-sm font-semibold text-slate-900">{b.brandName}</div>
                    <div className="mt-1 text-xs text-slate-500">Tone: {b.agentTone}</div>
                    <div className="mt-1 text-xs text-slate-500">Reminder delay: {b.reminderDelayMins} min</div>
                    <div className="mt-1 text-xs text-slate-500">Est. RTO cost: ₹{b.rtoCostInr}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Shipment Detail & Timeline Drawer */}
      {selectedShipment && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/30" onClick={() => setSelectedShipment(null)}>
          <div className="h-full w-full max-w-md overflow-y-auto bg-white p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">{selectedShipment.awb}</h3>
                <p className="text-xs text-slate-500">
                  {selectedShipment.brand} • {selectedShipment.addressCity} • {selectedShipment.pincode}
                </p>
              </div>
              <button onClick={() => setSelectedShipment(null)} className="rounded-lg p-1 hover:bg-slate-100">
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>

            <div className="mt-4 space-y-4 text-xs">
              <div className="rounded-xl bg-slate-50 p-3">
                <div><strong>Customer:</strong> {selectedShipment.customerName} ({selectedShipment.customerPhone})</div>
                <div className="mt-1"><strong>TMS Status:</strong> {selectedShipment.tmsStatus}</div>
                <div className="mt-1"><strong>Resolution:</strong> {selectedShipment.resolutionStatus}</div>
              </div>

              <div>
                <h4 className="mb-2 font-semibold text-slate-900">TMS Write Operations</h4>
                {selectedShipment.tmsWrites.length === 0 ? (
                  <p className="text-slate-400">No TMS write-backs yet.</p>
                ) : (
                  <div className="space-y-2">
                    {selectedShipment.tmsWrites.map((w) => (
                      <div key={w.id} className="rounded-lg border border-slate-200 p-2.5">
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-semibold">{w.operationType}</span>
                          <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                            {w.status} (x{w.attempts})
                          </span>
                        </div>
                        <div className="mt-1 truncate font-mono text-[10px] text-slate-400">Key: {w.idempotencyKey}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <h4 className="mb-2 font-semibold text-slate-900">Immutable Event Timeline</h4>
                {selectedShipment.timelineEvents.length === 0 ? (
                  <p className="text-slate-400">No timeline events recorded yet.</p>
                ) : (
                  <div className="space-y-2 border-l-2 border-indigo-100 pl-3">
                    {selectedShipment.timelineEvents.map((e) => (
                      <div key={e.id} className="relative">
                        <div className="font-mono text-[11px] font-semibold text-slate-800">{e.eventType}</div>
                        <div className="text-[10px] text-slate-400">
                          {e.source} • {new Date(e.createdAt).toLocaleString()}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Conversation Inspector & Operator Reply Modal */}
      {activeConv && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/30" onClick={() => setActiveConv(null)}>
          <div className="flex h-full w-full max-w-md flex-col bg-white p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">{activeConv.awb} • {activeConv.brand}</h3>
                <p className="text-[11px] text-slate-500">
                  {activeConv.customerName} • {activeConv.language.toUpperCase()} • {activeConv.humanTakeover ? 'HUMAN ACTIVE' : activeConv.state}
                </p>
              </div>
              <button onClick={() => setActiveConv(null)} className="rounded-lg p-1 hover:bg-slate-100">
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>

            <div className="my-3 flex-1 space-y-2 overflow-y-auto rounded-xl bg-slate-50 p-3 text-xs">
              {convMessages.map((m) => (
                <div
                  key={m.id}
                  className={`rounded-lg p-2.5 ${
                    m.sender === 'CUSTOMER'
                      ? 'bg-white ring-1 ring-slate-200'
                      : m.sender === 'SYSTEM_NOTE'
                        ? 'bg-amber-50 text-amber-900 ring-1 ring-amber-200'
                        : m.sender === 'OPERATOR'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-emerald-50 text-emerald-950 ring-1 ring-emerald-200'
                  }`}
                >
                  <div className="mb-0.5 text-[10px] font-semibold opacity-75">{m.sender}</div>
                  <div>{m.text}</div>
                </div>
              ))}
            </div>

            <form onSubmit={sendOperatorMessage} className="space-y-2 border-t border-slate-100 pt-3">
              <label className="flex items-center gap-2 text-[11px] text-slate-600">
                <input type="checkbox" checked={opInternal} onChange={(e) => setOpInternal(e.target.checked)} />
                Save as internal ops note (hidden from customer)
              </label>
              <div className="flex gap-2">
                <input
                  value={opReply}
                  onChange={(e) => setOpReply(e.target.value)}
                  placeholder={opInternal ? 'Write internal note…' : 'Send manual reply as operator…'}
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs outline-none focus:border-indigo-500"
                />
                <button type="submit" className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-700">
                  Send
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function KpiCard({
  icon: Icon,
  label,
  value,
  tone,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string | number;
  tone: 'indigo' | 'blue' | 'emerald' | 'amber' | 'rose' | 'slate';
}) {
  const toneClasses: Record<string, string> = {
    indigo: 'bg-indigo-50 text-indigo-600',
    blue: 'bg-sky-50 text-sky-600',
    emerald: 'bg-emerald-50 text-emerald-600',
    amber: 'bg-amber-50 text-amber-600',
    rose: 'bg-rose-50 text-rose-600',
    slate: 'bg-slate-100 text-slate-600',
  };
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-500">{label}</span>
        <div className={`flex h-8 w-8 items-center justify-center rounded-lg ${toneClasses[tone]}`}>
          <Icon className="h-4 w-4" />
        </div>
      </div>
      <div className="mt-3 text-2xl font-bold text-slate-900">{value}</div>
    </div>
  );
}
