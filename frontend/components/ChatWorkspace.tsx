"use client";

import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Bot,
  Clock,
  Loader2,
  LogOut,
  MapPin,
  Mic,
  MicOff,
  Pencil,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  User as UserIcon,
  Utensils,
  Volume2,
  VolumeX,
  Wallet,
} from "lucide-react";
import { fetchCart, fetchMe, streamChat } from "@/lib/api";
import type {
  AuthResponse,
  CartState,
  ChatTurn,
  OrderPreview,
  OrderState,
  ToolTraceItem,
  UserProfile,
} from "@/lib/types";
import { AuthModal } from "./AuthModal";
import { CartOrderSidebar } from "./CartOrderSidebar";
import { EditProfileModal } from "./EditProfileModal";
import { ToolTracePills } from "./ToolTracePills";

const TOKEN_STORAGE_KEY = "twiggy_genie_token";
const LAST_EMAIL_STORAGE_KEY = "twiggy_genie_last_email";

const EMPTY_CART: CartState = {
  restaurant_id: null,
  restaurant_name: null,
  items: [],
  total_amount: 0,
  eta_minutes: null,
  requires_high_value_reconfirm: false,
};

type SpeechLang = "en-US" | "en-IN" | "hi-IN";

const SPEECH_LANG_OPTIONS: Array<{ value: SpeechLang; label: string }> = [
  { value: "en-IN", label: "EN-IN" },
  { value: "en-US", label: "EN" },
  { value: "hi-IN", label: "HI-IN" },
];

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

interface TimeOfDayContext {
  label: string;
  timeLabel: string;
  prompts: string[];
}

function getTimeOfDayContext(now: Date): TimeOfDayContext {
  const hour = now.getHours();
  const timeLabel = now.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });

  if (hour >= 5 && hour < 11) {
    return {
      label: "Morning Breakfast",
      timeLabel,
      prompts: [
        "Light veg breakfast under ₹250",
        "South Indian tiffin under 30 mins",
        "Show my cart",
        "Yes, place the order",
      ],
    };
  }
  if (hour >= 11 && hour < 16) {
    return {
      label: "Lunch Cravings",
      timeLabel,
      prompts: [
        "Veg lunch combo under ₹300",
        "Quick biryani under 35 mins",
        "Show my cart",
        "Yes, place the order",
      ],
    };
  }
  if (hour >= 16 && hour < 20) {
    return {
      label: "Evening Cravings",
      timeLabel,
      prompts: [
        "Evening snacks under ₹200",
        "Spicy chaat without peanuts",
        "₹300 ke andar kuch spicy veg bhejo",
        "Yes, place the order",
      ],
    };
  }
  return {
    label: "Dinner & Late Night",
    timeLabel,
    prompts: [
      "Spicy veg dinner under ₹300 in 30 mins",
      "₹300 ke andar kuch spicy veg bhejo",
      "Show my cart",
      "Yes, place the order",
    ],
  };
}

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

function markdownToSpeechText(markdown: string): string {
  const lines = markdown
    .split("\n")
    .filter((line) => !line.trim().startsWith("|"));
  const cleaned = lines
    .join(" ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#*_~>-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length <= 280) return cleaned;
  const sliced = cleaned.slice(0, 280);
  const lastPeriod = sliced.lastIndexOf(".");
  if (lastPeriod > 120) {
    return sliced.slice(0, lastPeriod + 1);
  }
  const lastSpace = sliced.lastIndexOf(" ");
  return (lastSpace > 0 ? sliced.slice(0, lastSpace) : sliced) + ".";
}

function extractSideEffectsFromTool(
  item: ToolTraceItem,
  onPreview: (p: OrderPreview | null) => void,
  onOrder: (o: OrderState | null) => void
) {
  if (item.is_error || !item.result || typeof item.result !== "object") return;
  const res = item.result as Record<string, unknown>;
  if (item.tool === "preview_order" && typeof res.confirmation_id === "string") {
    onPreview(item.result as OrderPreview);
  } else if (
    (item.tool === "place_order" ||
      item.tool === "track_order" ||
      item.tool === "cancel_order") &&
    typeof res.id === "string"
  ) {
    onOrder(item.result as OrderState);
    if (item.tool === "place_order") {
      onPreview(null);
    }
  }
}

export function ChatWorkspace() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [lastEmail, setLastEmail] = useState("");
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [bootstrapping, setBootstrapping] = useState(true);

  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const [cart, setCart] = useState<CartState>(EMPTY_CART);
  const [pendingPreview, setPendingPreview] = useState<OrderPreview | null>(
    null
  );
  const [activeOrder, setActiveOrder] = useState<OrderState | null>(null);

  // Voice Ordering & Time-of-Day state
  const [speechSupported, setSpeechSupported] = useState(false);
  const [speechLang, setSpeechLang] = useState<SpeechLang>("en-IN");
  const [isListening, setIsListening] = useState(false);
  const [voiceOutEnabled, setVoiceOutEnabled] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [timeContext, setTimeContext] = useState<TimeOfDayContext>({
    label: "Genie Picks",
    timeLabel: "",
    prompts: [
      "Spicy veg under ₹300 in 30 mins",
      "Show my cart",
      "Make it two",
      "Yes, place the order",
    ],
  });

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const turnSeqRef = useRef(0);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const transcriptRef = useRef("");
  const manualStopRef = useRef(false);
  const sendHandlerRef = useRef<(rawText?: string) => Promise<void>>(
    async () => {}
  );

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns]);

  useEffect(() => {
    let cancelled = false;
    async function restoreSession() {
      await Promise.resolve();
      if (cancelled) return;

      setSpeechSupported(getSpeechRecognitionCtor() !== null);
      setTimeContext(getTimeOfDayContext(new Date()));

      const rememberedEmail =
        typeof window !== "undefined"
          ? window.localStorage.getItem(LAST_EMAIL_STORAGE_KEY) || ""
          : "";
      setLastEmail(rememberedEmail);

      const saved =
        typeof window !== "undefined"
          ? window.localStorage.getItem(TOKEN_STORAGE_KEY)
          : null;

      if (!saved) {
        if (!cancelled) {
          setBootstrapping(false);
          setAuthModalOpen(true);
        }
        return;
      }

      try {
        const [profile, currentCart] = await Promise.all([
          fetchMe(saved),
          fetchCart(saved),
        ]);
        if (!cancelled) {
          setToken(saved);
          setUser(profile);
          setCart(currentCart);
          if (!profile.email.endsWith("@twiggy.local")) {
            window.localStorage.setItem(LAST_EMAIL_STORAGE_KEY, profile.email);
            setLastEmail(profile.email);
          }
        }
      } catch {
        window.localStorage.removeItem(TOKEN_STORAGE_KEY);
        if (!cancelled) {
          setAuthModalOpen(true);
        }
      } finally {
        if (!cancelled) {
          setBootstrapping(false);
        }
      }
    }

    void restoreSession();

    const clockInterval = setInterval(() => {
      setTimeContext(getTimeOfDayContext(new Date()));
    }, 60_000);

    return () => {
      cancelled = true;
      clearInterval(clockInterval);
      recognitionRef.current?.abort();
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const stopSpeaking = () => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
  };

  const speakReply = (markdownText: string) => {
    if (
      !voiceOutEnabled ||
      typeof window === "undefined" ||
      !("speechSynthesis" in window)
    ) {
      return;
    }
    const spoken = markdownToSpeechText(markdownText);
    if (!spoken) return;

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(spoken);
    const voices = window.speechSynthesis.getVoices();
    const preferred =
      voices.find((v) => v.lang.toLowerCase() === speechLang.toLowerCase()) ||
      voices.find((v) => v.lang.toLowerCase() === "en-in") ||
      voices.find((v) => v.lang.toLowerCase().startsWith("hi")) ||
      voices.find((v) => v.lang.toLowerCase().startsWith("en"));

    if (preferred) {
      utterance.voice = preferred;
      utterance.lang = preferred.lang;
    } else {
      utterance.lang = speechLang;
    }
    utterance.onstart = () => setIsSpeaking(true);
    utterance.onend = () => setIsSpeaking(false);
    utterance.onerror = () => setIsSpeaking(false);
    window.speechSynthesis.speak(utterance);
  };

  const handleAuthenticated = async (
    auth: AuthResponse,
    isPersistentAccount: boolean
  ) => {
    window.localStorage.setItem(TOKEN_STORAGE_KEY, auth.token);
    if (isPersistentAccount) {
      window.localStorage.setItem(LAST_EMAIL_STORAGE_KEY, auth.user.email);
      setLastEmail(auth.user.email);
    }
    setToken(auth.token);
    setUser(auth.user);
    setTurns([]);
    setPendingPreview(null);
    setActiveOrder(null);
    setChatError(null);
    try {
      const currentCart = await fetchCart(auth.token);
      setCart(currentCart);
    } catch {
      setCart(EMPTY_CART);
    }
  };

  const handleLogout = () => {
    stopSpeaking();
    recognitionRef.current?.abort();
    setIsListening(false);
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
    setToken(null);
    setUser(null);
    setTurns([]);
    setCart(EMPTY_CART);
    setPendingPreview(null);
    setActiveOrder(null);
    setChatError(null);
    setAuthModalOpen(true);
  };

  const handleSend = async (rawText?: string) => {
    const message = (rawText ?? input).trim();
    if (!message || sending) return;
    if (!token) {
      setAuthModalOpen(true);
      return;
    }

    stopSpeaking();
    setChatError(null);
    if (!rawText) setInput("");

    const history = turns
      .filter((t) => !t.isStreaming && t.content.trim().length > 0)
      .map((t) => ({ role: t.role, content: t.content }));

    turnSeqRef.current += 1;
    const userTurnId = `user-${turnSeqRef.current}`;
    turnSeqRef.current += 1;
    const assistantTurnId = `assistant-${turnSeqRef.current}`;

    setTurns((prev) => [
      ...prev,
      { id: userTurnId, role: "user", content: message },
      {
        id: assistantTurnId,
        role: "assistant",
        content: "",
        toolTrace: [],
        isStreaming: true,
      },
    ]);
    setSending(true);

    let accumulatedReply = "";
    try {
      await streamChat(token, message, history, {
        onToken: (text) => {
          accumulatedReply += text;
          setTurns((prev) =>
            prev.map((turn) =>
              turn.id === assistantTurnId
                ? { ...turn, content: turn.content + text }
                : turn
            )
          );
        },
        onTool: (toolItem) => {
          extractSideEffectsFromTool(
            toolItem,
            setPendingPreview,
            setActiveOrder
          );
          setTurns((prev) =>
            prev.map((turn) =>
              turn.id === assistantTurnId
                ? {
                    ...turn,
                    toolTrace: [...(turn.toolTrace || []), toolItem],
                  }
                : turn
            )
          );
        },
        onCart: (nextCart) => {
          setCart(nextCart);
        },
        onDone: (donePayload) => {
          setCart(donePayload.cart);
          for (const item of donePayload.tool_trace) {
            extractSideEffectsFromTool(
              item,
              setPendingPreview,
              setActiveOrder
            );
          }
          setTurns((prev) =>
            prev.map((turn) =>
              turn.id === assistantTurnId
                ? {
                    ...turn,
                    toolTrace:
                      donePayload.tool_trace.length > 0
                        ? donePayload.tool_trace
                        : turn.toolTrace,
                    usage: donePayload.usage,
                    isStreaming: false,
                  }
                : turn
            )
          );
          if (accumulatedReply.trim()) {
            speakReply(accumulatedReply);
          }
        },
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to stream response.";
      setChatError(msg);
      setTurns((prev) =>
        prev.map((turn) =>
          turn.id === assistantTurnId
            ? {
                ...turn,
                content:
                  turn.content ||
                  "Sorry, I ran into an error reaching Twiggy Genie.",
                isStreaming: false,
              }
            : turn
        )
      );
    } finally {
      setSending(false);
    }
  };

  useEffect(() => {
    sendHandlerRef.current = handleSend;
  });

  const handleToggleListening = () => {
    if (!speechSupported || sending) return;
    stopSpeaking();

    if (isListening) {
      manualStopRef.current = true;
      recognitionRef.current?.stop();
      setIsListening(false);
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;

    const recognition = new Ctor();
    recognition.lang = speechLang;
    recognition.interimResults = true;
    recognition.continuous = false;
    transcriptRef.current = "";
    manualStopRef.current = false;

    recognition.onresult = (event) => {
      let combined = "";
      for (let i = 0; i < event.results.length; i += 1) {
        combined += event.results[i][0]?.transcript || "";
      }
      const normalized = combined.trim();
      transcriptRef.current = normalized;
      setInput(normalized);
    };

    recognition.onerror = (event) => {
      if (event.error !== "aborted" && event.error !== "no-speech") {
        setChatError(`Voice input error: ${event.error}`);
      }
      setIsListening(false);
    };

    recognition.onend = () => {
      setIsListening(false);
      const spokenText = transcriptRef.current.trim();
      transcriptRef.current = "";
      if (!manualStopRef.current && spokenText) {
        setInput("");
        void sendHandlerRef.current(spokenText);
      }
    };

    recognitionRef.current = recognition;
    setChatError(null);
    setIsListening(true);
    recognition.start();
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-50">
      {/* Header & Active Profile Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-orange-600 text-white shadow-xs">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-slate-900">
                Twiggy Genie
              </h1>
              <p className="text-[11px] text-slate-500">
                MCP-powered AI food concierge
              </p>
            </div>
          </div>

          {user && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setEditProfileOpen(true)}
                className="flex flex-wrap items-center gap-1.5 rounded-full p-0.5 transition hover:bg-slate-100/80"
                title="Click to edit profile"
              >
                <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
                  <MapPin className="h-3 w-3 text-orange-600" />
                  {user.city}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700">
                  <Utensils className="h-3 w-3" />
                  {user.diet}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800">
                  <ShieldAlert className="h-3 w-3" />
                  {user.allergens.length > 0
                    ? `No ${user.allergens.join(", ")}`
                    : "No allergens"}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-orange-50 px-2.5 py-1 text-xs font-medium text-orange-700">
                  <Wallet className="h-3 w-3" />₹
                  {user.budget.toLocaleString()}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setEditProfileOpen(true)}
                className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
              >
                <Pencil className="h-3 w-3" />
                Edit Profile
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {isSpeaking && (
              <button
                type="button"
                onClick={stopSpeaking}
                className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-100"
              >
                <Square className="h-3 w-3 fill-current" />
                Stop speaking
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (voiceOutEnabled) stopSpeaking();
                setVoiceOutEnabled((prev) => !prev);
              }}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                voiceOutEnabled
                  ? "border-orange-300 bg-orange-50 text-orange-700"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
              }`}
              title="Read Genie replies aloud"
            >
              {voiceOutEnabled ? (
                <Volume2 className="h-3.5 w-3.5" />
              ) : (
                <VolumeX className="h-3.5 w-3.5" />
              )}
              Voice Replies
            </button>
            <button
              type="button"
              onClick={() => {
                stopSpeaking();
                setTurns([]);
                setChatError(null);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              New Chat
            </button>
            {user ? (
              <>
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800"
                >
                  <UserIcon className="h-3.5 w-3.5" />
                  Switch Profile
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                  title="Log out (keeps your remembered email for quick re-login)"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Log Out
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800"
              >
                <UserIcon className="h-3.5 w-3.5" />
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main 2-Column Workspace */}
      <main className="mx-auto grid w-full max-w-7xl flex-1 grid-cols-1 gap-6 px-4 py-5 sm:px-6 lg:grid-cols-12">
        {/* Streaming Genie Chat Column */}
        <section className="flex h-[calc(100vh-8.5rem)] min-h-[520px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs lg:col-span-8">
          <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
            {bootstrapping ? (
              <div className="flex h-full items-center justify-center text-sm text-slate-500">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-orange-600" />
                Loading session...
              </div>
            ) : turns.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-50 text-orange-600">
                  <Sparkles className="h-6 w-6" />
                </div>
                <h2 className="text-lg font-semibold text-slate-900">
                  What are you craving{user ? ` in ${user.city}` : ""}?
                </h2>
                <p className="mt-1 max-w-md text-xs text-slate-500">
                  Ask in English or Hinglish—or tap the mic. Every search, menu
                  check, and cart addition runs through deterministic diet,
                  allergen, and confirmation guardrails.
                </p>

                <div className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-orange-200 bg-orange-50/70 px-3 py-1 text-[11px] font-medium text-orange-700">
                  <Clock className="h-3 w-3" />
                  <span>
                    {timeContext.label}
                    {timeContext.timeLabel ? ` · ${timeContext.timeLabel}` : ""}
                  </span>
                </div>

                <div className="mt-3 flex max-w-lg flex-wrap justify-center gap-2">
                  {timeContext.prompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => handleSend(prompt)}
                      className="rounded-full border border-slate-200 bg-slate-50 px-3.5 py-1.5 text-xs font-medium text-slate-700 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              turns.map((turn) => (
                <div
                  key={turn.id}
                  className={`flex gap-3 ${
                    turn.role === "user" ? "justify-end" : "justify-start"
                  }`}
                >
                  {turn.role === "assistant" && (
                    <div className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-orange-600 text-white">
                      <Bot className="h-4 w-4" />
                    </div>
                  )}

                  <div
                    className={`max-w-[85%] ${
                      turn.role === "user" ? "order-first" : ""
                    }`}
                  >
                    {turn.role === "assistant" &&
                      turn.toolTrace &&
                      turn.toolTrace.length > 0 && (
                        <ToolTracePills trace={turn.toolTrace} />
                      )}

                    <div
                      className={`rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                        turn.role === "user"
                          ? "bg-slate-900 text-white"
                          : "border border-slate-200 bg-slate-50/70 text-slate-900"
                      }`}
                    >
                      {turn.content ? (
                        turn.role === "assistant" ? (
                          <div className="space-y-2 break-words">
                            <ReactMarkdown
                              remarkPlugins={[remarkGfm]}
                              components={{
                                p: ({ children }) => (
                                  <p className="my-1.5 leading-relaxed first:mt-0 last:mb-0">
                                    {children}
                                  </p>
                                ),
                                strong: ({ children }) => (
                                  <strong className="font-semibold text-slate-900">
                                    {children}
                                  </strong>
                                ),
                                ul: ({ children }) => (
                                  <ul className="my-1.5 list-disc space-y-1 pl-5">
                                    {children}
                                  </ul>
                                ),
                                ol: ({ children }) => (
                                  <ol className="my-1.5 list-decimal space-y-1 pl-5">
                                    {children}
                                  </ol>
                                ),
                                li: ({ children }) => (
                                  <li className="leading-relaxed">{children}</li>
                                ),
                                h1: ({ children }) => (
                                  <h1 className="mt-2.5 mb-1 text-base font-bold text-slate-900">
                                    {children}
                                  </h1>
                                ),
                                h2: ({ children }) => (
                                  <h2 className="mt-2 mb-1 text-sm font-bold text-slate-900">
                                    {children}
                                  </h2>
                                ),
                                h3: ({ children }) => (
                                  <h3 className="mt-2 mb-1 text-sm font-semibold text-slate-900">
                                    {children}
                                  </h3>
                                ),
                                code: ({ children }) => (
                                  <code className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-xs text-slate-800">
                                    {children}
                                  </code>
                                ),
                                blockquote: ({ children }) => (
                                  <blockquote className="my-2 border-l-2 border-orange-400 pl-3 text-slate-700">
                                    {children}
                                  </blockquote>
                                ),
                                table: ({ children }) => (
                                  <div className="my-2.5 overflow-x-auto rounded-xl border border-slate-200 bg-white">
                                    <table className="w-full border-collapse text-left text-xs">
                                      {children}
                                    </table>
                                  </div>
                                ),
                                thead: ({ children }) => (
                                  <thead className="bg-slate-100/90 text-slate-700">
                                    {children}
                                  </thead>
                                ),
                                th: ({ children }) => (
                                  <th className="border-b border-slate-200 px-3 py-2 font-semibold whitespace-nowrap">
                                    {children}
                                  </th>
                                ),
                                td: ({ children }) => (
                                  <td className="border-b border-slate-100 px-3 py-2 align-top text-slate-800">
                                    {children}
                                  </td>
                                ),
                                tr: ({ children }) => (
                                  <tr className="last:[&>td]:border-b-0">
                                    {children}
                                  </tr>
                                ),
                              }}
                            >
                              {turn.content}
                            </ReactMarkdown>
                          </div>
                        ) : (
                          <div className="whitespace-pre-wrap break-words">
                            {turn.content}
                          </div>
                        )
                      ) : turn.isStreaming ? (
                        <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-600" />
                          Thinking &amp; calling MCP tools...
                        </span>
                      ) : null}
                    </div>

                    {turn.role === "assistant" &&
                      turn.usage &&
                      turn.usage.total_tokens > 0 && (
                        <div className="mt-1 text-[10px] text-slate-400">
                          Tokens: {turn.usage.total_tokens.toLocaleString()} (
                          {turn.usage.prompt_tokens.toLocaleString()} prompt +{" "}
                          {turn.usage.completion_tokens.toLocaleString()}{" "}
                          completion)
                        </div>
                      )}
                  </div>

                  {turn.role === "user" && (
                    <div className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-200 text-slate-700">
                      <UserIcon className="h-4 w-4" />
                    </div>
                  )}
                </div>
              ))
            )}
            <div ref={chatEndRef} />
          </div>

          {chatError && (
            <div className="border-t border-red-100 bg-red-50 px-4 py-2 text-xs font-medium text-red-700">
              {chatError}
            </div>
          )}

          {/* Quick Chips + Voice + Input Bar */}
          <div className="border-t border-slate-200 bg-slate-50/60 p-3 sm:p-4">
            {turns.length > 0 && (
              <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-full bg-orange-50 px-2 py-0.5 text-[10px] font-medium text-orange-700">
                  <Clock className="h-2.5 w-2.5" />
                  {timeContext.label}
                  {timeContext.timeLabel ? ` · ${timeContext.timeLabel}` : ""}
                </span>
                {timeContext.prompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={sending}
                    onClick={() => handleSend(prompt)}
                    className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 transition hover:border-orange-300 hover:text-orange-700 disabled:opacity-50"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}

            {isListening && (
              <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-red-200 bg-red-50 px-3 py-1 text-xs font-semibold text-red-700">
                <span className="h-2 w-2 animate-ping rounded-full bg-red-600" />
                Listening ({speechLang})... speak now
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSend();
              }}
              className="flex items-end gap-2"
            >
              <textarea
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder={
                  user
                    ? `Ask in English or Hinglish (e.g., Spicy ${user.diet} under ₹${user.budget})...`
                    : "Sign in or start Quick Demo to chat..."
                }
                className="max-h-32 min-h-[42px] flex-1 resize-none rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-100"
              />

              {/* Speech Language Selector */}
              <select
                value={speechLang}
                onChange={(e) => setSpeechLang(e.target.value as SpeechLang)}
                disabled={!speechSupported || isListening}
                title="Voice input language"
                aria-label="Voice input language"
                className="h-[42px] rounded-xl border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700 outline-none focus:border-orange-500 disabled:opacity-50"
              >
                {SPEECH_LANG_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              {/* Mic Button */}
              <button
                type="button"
                onClick={handleToggleListening}
                disabled={!speechSupported || sending}
                title={
                  speechSupported
                    ? isListening
                      ? "Stop listening"
                      : `Speak in ${speechLang}`
                    : "Voice input is not supported in this browser (use Chrome or Edge)"
                }
                aria-label={isListening ? "Stop voice input" : "Start voice input"}
                className={`inline-flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-xl border transition disabled:cursor-not-allowed disabled:opacity-45 ${
                  isListening
                    ? "animate-pulse border-red-400 bg-red-600 text-white"
                    : "border-slate-200 bg-white text-slate-700 hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
                }`}
              >
                {isListening ? (
                  <MicOff className="h-4 w-4" />
                ) : (
                  <Mic className="h-4 w-4" />
                )}
              </button>

              <button
                type="submit"
                disabled={sending || !input.trim()}
                className="inline-flex h-[42px] items-center justify-center gap-1.5 rounded-xl bg-orange-600 px-4 text-sm font-semibold text-white shadow-xs transition hover:bg-orange-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                <span className="hidden sm:inline">Send</span>
              </button>
            </form>
          </div>
        </section>

        {/* Right Sidebar: Live Cart + Order Tracker */}
        <div className="lg:col-span-4">
          <CartOrderSidebar
            token={token}
            cart={cart}
            pendingPreview={pendingPreview}
            activeOrder={activeOrder}
            onCartUpdated={setCart}
            onPreviewUpdated={setPendingPreview}
            onOrderUpdated={setActiveOrder}
          />
        </div>
      </main>

      <AuthModal
        key={authModalOpen ? `open-${lastEmail}` : "closed"}
        isOpen={authModalOpen}
        canClose={Boolean(user)}
        initialEmail={lastEmail}
        initialTab={lastEmail ? "login" : "demo"}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={handleAuthenticated}
      />

      {editProfileOpen && token && user && (
        <EditProfileModal
          token={token}
          user={user}
          onClose={() => setEditProfileOpen(false)}
          onSaved={(updatedUser) => setUser(updatedUser)}
        />
      )}
    </div>
  );
}
