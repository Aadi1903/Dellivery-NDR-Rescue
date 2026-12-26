import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { CheckCircle2, Globe, Package, Send, ShieldCheck } from 'lucide-react';

interface ChatMessage {
  id: string;
  sender: string;
  text: string;
  createdAt: string;
}

interface ChatSession {
  id: string;
  state: string;
  language: string;
  humanTakeover: boolean;
  shipment: {
    awb: string;
    brand: string;
    city: string;
    codAmount: number;
    paymentMode: string;
    reasonCode: string;
  };
  outcome?: { outcomeType: string; reattemptDate?: string; reattemptSlot?: string; addressPincode?: string } | null;
  messages: ChatMessage[];
}

const QUICK_REPLIES = [
  'Tomorrow morning',
  'Day after tomorrow evening',
  'Switch to prepaid',
  'Cancel / never ordered',
  'STOP',
];

export default function CustomerChat() {
  const { conversationId } = useParams<{ conversationId: string }>();
  const [session, setSession] = useState<ChatSession | null>(null);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  async function loadChat() {
    if (!conversationId) return;
    try {
      const res = await fetch(`/api/chat/${conversationId}`);
      if (!res.ok) throw new Error('Conversation not found');
      const data = (await res.json()) as ChatSession;
      setSession(data);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load chat');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadChat();
  }, [conversationId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session?.messages?.length, sending]);

  async function sendMessage(text: string) {
    if (!text.trim() || !conversationId || sending) return;
    setSending(true);
    setInput('');
    try {
      const res = await fetch(`/api/chat/${conversationId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text.trim() }),
      });
      if (!res.ok) throw new Error('Failed to send message');
      await loadChat();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Send failed');
    } finally {
      setSending(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100">
        <p className="text-sm text-slate-600">Loading delivery assistant…</p>
      </div>
    );
  }

  if (error || !session) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
        <div className="max-w-sm rounded-2xl bg-white p-6 text-center shadow-sm">
          <Package className="mx-auto mb-3 h-10 w-10 text-rose-500" />
          <h1 className="text-lg font-semibold text-slate-900">Chat unavailable</h1>
          <p className="mt-1 text-sm text-slate-500">{error || 'Conversation could not be found.'}</p>
        </div>
      </div>
    );
  }

  const isClosed = ['OPTED_OUT', 'CLOSED'].includes(session.state);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-100 p-0 sm:p-4">
      <div className="flex h-screen w-full max-w-md flex-col overflow-hidden bg-[#efeae2] shadow-xl sm:h-[760px] sm:rounded-3xl sm:border sm:border-slate-200">
        {/* WhatsApp-style header */}
        <div className="flex items-center justify-between bg-[#075e54] px-4 py-3 text-white">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-400/20 font-semibold text-emerald-100">
              D
            </div>
            <div>
              <div className="flex items-center gap-1.5 text-sm font-semibold">
                Dellivery Rescue
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-300" />
              </div>
              <div className="text-[11px] text-emerald-100/90">
                {session.shipment.brand} • {session.shipment.awb}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-medium uppercase">
            <Globe className="h-3 w-3" />
            {session.language}
          </div>
        </div>

        {/* Shipment context banner */}
        <div className="flex items-center justify-between border-b border-amber-200/70 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span>
            Status: <strong>{session.state.replace(/_/g, ' ')}</strong>
          </span>
          <span>
            {session.shipment.paymentMode} • ₹{session.shipment.codAmount}
          </span>
        </div>

        {/* Messages */}
        <div className="flex-1 space-y-2.5 overflow-y-auto px-3 py-4">
          {session.messages.map((m) => {
            const isCustomer = m.sender === 'CUSTOMER';
            return (
              <div key={m.id} className={`flex ${isCustomer ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[82%] rounded-2xl px-3.5 py-2 text-sm shadow-sm ${
                    isCustomer
                      ? 'rounded-tr-sm bg-[#d9fdd3] text-slate-900'
                      : 'rounded-tl-sm bg-white text-slate-900'
                  }`}
                >
                  <p className="whitespace-pre-wrap leading-relaxed">{m.text}</p>
                  <div className="mt-1 text-right text-[10px] text-slate-500">
                    {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </div>
                </div>
              </div>
            );
          })}

          {sending && (
            <div className="flex justify-start">
              <div className="rounded-2xl rounded-tl-sm bg-white px-4 py-2 text-xs text-slate-500 shadow-sm">
                Typing…
              </div>
            </div>
          )}

          {session.state === 'RESOLVED' && session.outcome && (
            <div className="mx-auto my-2 flex max-w-xs items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              <span>Resolution recorded: {session.outcome.outcomeType.replace(/_/g, ' ')}</span>
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {/* Quick replies */}
        {!isClosed && (
          <div className="flex gap-1.5 overflow-x-auto border-t border-slate-200/80 bg-white/80 px-3 py-2">
            {QUICK_REPLIES.map((q) => (
              <button
                key={q}
                onClick={() => sendMessage(q)}
                disabled={sending}
                className="shrink-0 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800 transition hover:bg-emerald-100"
              >
                {q}
              </button>
            ))}
          </div>
        )}

        {/* Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendMessage(input);
          }}
          className="flex items-center gap-2 bg-[#f0f2f5] p-3"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={isClosed || sending}
            placeholder={isClosed ? 'Conversation closed' : 'Type a message (English, Hindi, Hinglish, Tamil)…'}
            className="flex-1 rounded-full bg-white px-4 py-2.5 text-sm text-slate-900 outline-none ring-1 ring-slate-200 focus:ring-2 focus:ring-emerald-600 disabled:bg-slate-100"
          />
          <button
            type="submit"
            disabled={isClosed || sending || !input.trim()}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[#075e54] text-white transition hover:bg-[#064e46] disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
          </button>
        </form>
      </div>
    </div>
  );
}
