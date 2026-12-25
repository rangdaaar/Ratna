import {
  Camera,
  Check,
  Copy,
  ImagePlus,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { hapticTap } from '../utils/haptics';

export interface StudyAiContext {
  source?: 'home' | 'player' | 'dpp';
  lectureTitle?: string;
  subtitle?: string;
  subject?: string;
  timestampLabel?: string;
  questionText?: string;
  slideTitle?: string;
}

interface ChatMessageItem {
  id: string;
  role: 'user' | 'model';
  text: string;
  imagePreview?: string;
  error?: boolean;
  isWelcome?: boolean;
}

interface StudyAiChatViewProps {
  variant: 'modal' | 'panel';
  context?: StudyAiContext;
  initialPrompt?: string | null;
  onConsumeInitialPrompt?: () => void;
  onCaptureVideoFrame?: () => Promise<{ base64: string; mimeType: string; preview: string } | null>;
  onClose?: () => void;
}

function renderInlineFormatting(line: string) {
  const tokens = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return (
        <strong key={i} className="font-semibold text-slate-950 dark:text-white">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code
          key={i}
          className="px-1.5 py-0.5 rounded bg-sky-500/15 dark:bg-sky-400/15 text-[#0284c7] dark:text-[#38bdf8] font-mono text-[11.5px]"
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={i}>{tok}</Fragment>;
  });
}

function FormattedAiText({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  return (
    <div className="space-y-1.5 text-[13px] leading-[1.58] text-slate-800 dark:text-slate-100 break-words">
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) return <div key={idx} className="h-1" />;

        if (/^#{1,3}\s+/.test(line)) {
          const heading = line.replace(/^#{1,3}\s+/, '').replace(/\*\*/g, '');
          return (
            <p key={idx} className="text-[13.5px] font-bold text-slate-950 dark:text-white pt-1.5 tracking-[-0.01em]">
              {heading}
            </p>
          );
        }

        if (/^[-*•]\s+/.test(line)) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-0.5">
              <span className="text-[#0284c7] dark:text-[#38bdf8] font-bold mt-[1px] shrink-0">•</span>
              <span className="flex-1 min-w-0">
                {renderInlineFormatting(line.replace(/^[-*•]\s+/, ''))}
              </span>
            </div>
          );
        }

        const numMatch = /^(\d+)[.)]\s+(.*)$/.exec(line);
        if (numMatch) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-0.5">
              <span className="text-[#0284c7] dark:text-[#38bdf8] font-mono text-[11.5px] font-bold mt-[2px] shrink-0 tabular-nums">
                {numMatch[1]}.
              </span>
              <span className="flex-1 min-w-0">{renderInlineFormatting(numMatch[2])}</span>
            </div>
          );
        }

        return <p key={idx}>{renderInlineFormatting(line)}</p>;
      })}
    </div>
  );
}

async function compressImageFileToJpeg(
  file: File,
): Promise<{ base64: string; mimeType: string; preview: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image'));
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        const maxSide = 960;
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (w > maxSide || h > maxSide) {
          if (w >= h) {
            h = Math.round((h * maxSide) / w);
            w = maxSide;
          } else {
            w = Math.round((w * maxSide) / h);
            h = maxSide;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, w);
        canvas.height = Math.max(1, h);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas unavailable'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const outUrl = canvas.toDataURL('image/jpeg', 0.82);
        resolve({
          base64: outUrl.replace(/^data:image\/jpeg;base64,/, ''),
          mimeType: 'image/jpeg',
          preview: outUrl,
        });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

function buildWelcomeMessage(variant: 'modal' | 'panel', lectureTitle?: string): ChatMessageItem {
  return {
    id: 'welcome_msg',
    role: 'model',
    isWelcome: true,
    text:
      variant === 'panel'
        ? lectureTitle
          ? `Hi! Main **Study Ace AI** hoon. **${lectureTitle}** me koi bhi doubt aaye to niche likho ya board capture karo — main easy language me samjha dunga.`
          : 'Hi! Main **Study Ace AI** hoon. Lecture me koi bhi doubt aaye to niche likho ya board capture karo — main easy language me samjha dunga.'
        : 'Hi! Main **Study Ace AI** hoon. Apna koi bhi doubt, question ya photo bhejo — main simple aur easy language me samjha dunga.',
  };
}

export function StudyAiChatView({
  variant,
  context,
  initialPrompt,
  onConsumeInitialPrompt,
  onCaptureVideoFrame,
  onClose,
}: StudyAiChatViewProps) {
  const welcomeMessage = useMemo(
    () => buildWelcomeMessage(variant, context?.lectureTitle),
    [variant, context?.lectureTitle],
  );
  const [messages, setMessages] = useState<ChatMessageItem[]>(() => [welcomeMessage]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [attachedImage, setAttachedImage] = useState<{
    base64: string;
    mimeType: string;
    preview: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [capturingFrame, setCapturingFrame] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Keep welcome message synced if user switches lectures before asking anything
  useEffect(() => {
    setMessages((prev) => {
      if (prev.length === 1 && prev[0].isWelcome) {
        return [welcomeMessage];
      }
      return prev;
    });
  }, [welcomeMessage]);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [messages, streaming, scrollToBottom]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const stopStreaming = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
  }, []);

  const hasUserMessages = messages.some((m) => m.role === 'user');

  const sendMessage = useCallback(
    async (
      customText?: string,
      customImage?: { base64: string; mimeType: string; preview: string } | null,
    ) => {
      const textToSend = (customText ?? input).trim();
      const imageToSend = customImage !== undefined ? customImage : attachedImage;
      if (!textToSend && !imageToSend) return;
      if (streaming) return;

      const finalUserText = textToSend || 'Is image ko easy language me samjhao.';
      hapticTap();

      const userMsg: ChatMessageItem = {
        id: `u_${Date.now()}`,
        role: 'user',
        text: finalUserText,
        imagePreview: imageToSend?.preview,
      };
      const aiMsgId = `a_${Date.now() + 1}`;
      const historyPayload = [
        ...messages
          .filter((m) => !m.error && !m.isWelcome)
          .map((m) => ({ role: m.role, text: m.text })),
        { role: 'user' as const, text: finalUserText },
      ];

      setMessages((prev) => [
        ...prev,
        userMsg,
        { id: aiMsgId, role: 'model', text: '' },
      ]);
      if (customText === undefined) setInput('');
      setAttachedImage(null);
      setStreaming(true);

      const ctrl = new AbortController();
      abortRef.current = ctrl;

      try {
        const resp = await fetch('/api/ai/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            messages: historyPayload,
            context,
            ...(imageToSend
              ? {
                  imageBase64: imageToSend.base64,
                  imageMimeType: imageToSend.mimeType,
                }
              : {}),
          }),
        });

        if (!resp.ok || !resp.body) {
          const errJson = await resp.json().catch(() => null);
          throw new Error(
            (errJson as { error?: string } | null)?.error ||
              `AI service returned HTTP ${resp.status}`,
          );
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let accumulated = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;
            const jsonStr = line.slice(5).trim();
            if (!jsonStr) continue;
            try {
              const evt = JSON.parse(jsonStr) as {
                type?: string;
                text?: string;
                message?: string;
              };
              if (evt.type === 'delta' && evt.text) {
                accumulated += evt.text;
                const snapshot = accumulated;
                setMessages((prev) =>
                  prev.map((m) => (m.id === aiMsgId ? { ...m, text: snapshot } : m)),
                );
              } else if (evt.type === 'error') {
                throw new Error(evt.message || 'AI Tutor error');
              }
            } catch (parseErr) {
              if (parseErr instanceof Error && !parseErr.message.includes('JSON')) {
                throw parseErr;
              }
            }
          }
        }

        if (!accumulated.trim()) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === aiMsgId
                ? {
                    ...m,
                    text: 'Koi response nahi mila. Kripya dobara try karein.',
                    error: true,
                  }
                : m,
            ),
          );
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === aiMsgId && !m.text.trim()
                ? { ...m, text: 'Response stopped.' }
                : m,
            ),
          );
        } else {
          const msg =
            err instanceof Error
              ? err.message
              : 'Network issue aa gaya. Dobara try karein.';
          setMessages((prev) =>
            prev.map((m) =>
              m.id === aiMsgId
                ? { ...m, text: msg, error: true }
                : m,
            ),
          );
        }
      } finally {
        abortRef.current = null;
        setStreaming(false);
      }
    },
    [input, attachedImage, streaming, messages, context],
  );

  // Auto-send initialPrompt if passed (e.g. from DPP "Ask AI")
  useEffect(() => {
    if (!initialPrompt || streaming) return;
    onConsumeInitialPrompt?.();
    void sendMessage(initialPrompt);
  }, [initialPrompt, streaming, onConsumeInitialPrompt, sendMessage]);

  const handleCaptureFrame = async () => {
    if (!onCaptureVideoFrame || capturingFrame || streaming) return;
    hapticTap();
    setCapturingFrame(true);
    try {
      const frame = await onCaptureVideoFrame();
      if (frame) {
        setAttachedImage(frame);
        inputRef.current?.focus();
      }
    } finally {
      setCapturingFrame(false);
    }
  };

  const handleFilePicked = async (file: File | null) => {
    if (!file) return;
    try {
      const compressed = await compressImageFileToJpeg(file);
      setAttachedImage(compressed);
      inputRef.current?.focus();
    } catch {
      // ignore invalid image
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-transparent text-slate-900 dark:text-white">
      {/* Header — clean modal title bar */}
      {variant === 'modal' && (
        <div className="px-4 py-3 border-b border-sky-200/50 dark:border-sky-300/15 flex items-center justify-between gap-2.5 shrink-0 backdrop-blur-md">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg sa-btn-cyan flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-white" />
            </div>
            <h2 className="text-[15px] font-bold text-slate-950 dark:text-white leading-tight truncate">
              Study Ace AI
            </h2>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {hasUserMessages && (
              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  stopStreaming();
                  setMessages([welcomeMessage]);
                  setAttachedImage(null);
                }}
                title="New Chat"
                aria-label="New Chat"
                className="w-8 h-8 rounded-lg bg-white/70 hover:bg-white/95 dark:bg-white/[0.07] dark:hover:bg-white/[0.14] border border-sky-200/60 dark:border-sky-300/15 text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white flex items-center justify-center cursor-pointer transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}
            {onClose && (
              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  stopStreaming();
                  onClose();
                }}
                aria-label="Close Study Ace AI"
                className="w-8 h-8 rounded-lg bg-white/70 hover:bg-white/95 dark:bg-white/[0.07] dark:hover:bg-white/[0.14] border border-sky-200/60 dark:border-sky-300/15 text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white flex items-center justify-center cursor-pointer transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Minimal clear button in side-panel variant only when user has chatted */}
      {variant === 'panel' && hasUserMessages && (
        <div className="px-3 py-1.5 border-b border-sky-200/50 dark:border-sky-300/15 flex items-center justify-between gap-2 shrink-0 bg-white/55 dark:bg-[#071122]/65 backdrop-blur-md">
          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            {context?.timestampLabel ? `Video · ${context.timestampLabel}` : 'Study Ace AI'}
          </span>
          <button
            type="button"
            onClick={() => {
              hapticTap();
              stopStreaming();
              setMessages([welcomeMessage]);
              setAttachedImage(null);
            }}
            title="Clear Chat"
            aria-label="Clear Chat"
            className="h-6.5 px-2 rounded-md bg-white/75 hover:bg-white dark:bg-white/[0.07] dark:hover:bg-white/[0.14] text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white inline-flex items-center gap-1 text-[11px] font-semibold cursor-pointer shrink-0"
          >
            <RotateCcw className="w-3 h-3" />
            <span>New</span>
          </button>
        </div>
      )}

      {/* Chat Messages Scroll Area — Starts cleanly with AI's single welcome message */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-3 sm:px-4 py-3 space-y-3 min-h-0"
      >
        {messages.map((msg, idx) => {
          const isUser = msg.role === 'user';
          const isLastStreaming =
            !isUser && streaming && idx === messages.length - 1;
          return (
            <div
              key={msg.id}
              className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[92%] rounded-2xl px-3 py-2 backdrop-blur-md ${
                  isUser
                    ? 'sa-btn-cyan text-white font-medium rounded-br-md'
                    : msg.error
                      ? 'bg-rose-500/12 border border-rose-500/35 text-rose-700 dark:text-rose-200 rounded-bl-md'
                      : 'sr-surface text-slate-800 dark:text-slate-100 rounded-bl-md'
                }`}
              >
                {msg.imagePreview && (
                  <img
                    src={msg.imagePreview}
                    alt="Attached doubt"
                    className="max-h-36 w-auto rounded-lg mb-2 border border-black/10 dark:border-white/15 object-contain"
                  />
                )}
                {isUser ? (
                  <p className="text-[13px] leading-relaxed whitespace-pre-wrap break-words">
                    {msg.text}
                  </p>
                ) : msg.text ? (
                  <FormattedAiText text={msg.text} />
                ) : (
                  <div className="flex items-center gap-2 py-1 text-[12px] text-slate-600 dark:text-slate-300">
                    <span className="w-3.5 h-3.5 rounded-full border-2 border-transparent border-t-[#0ea5e9] border-r-[#0ea5e9] animate-spin" />
                    <span>Thinking…</span>
                  </div>
                )}

                {!isUser && msg.text && !msg.isWelcome && !isLastStreaming && !msg.error && (
                  <div className="mt-1.5 pt-1 border-t border-sky-200/40 dark:border-sky-300/10 flex items-center justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        hapticTap();
                        void navigator.clipboard?.writeText(msg.text);
                        setCopiedId(msg.id);
                        setTimeout(() => setCopiedId((c) => (c === msg.id ? null : c)), 1600);
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                    >
                      {copiedId === msg.id ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-500 dark:text-emerald-400" />
                          <span className="text-emerald-600 dark:text-emerald-400">Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Bottom Composer */}
      <div className="px-3 py-2 border-t border-sky-200/50 dark:border-sky-300/15 bg-white/60 dark:bg-[#071122]/75 backdrop-blur-xl shrink-0">
        {attachedImage && (
          <div className="mb-2 flex items-center gap-2 p-1.5 rounded-xl sr-surface">
            <img
              src={attachedImage.preview}
              alt="Doubt attachment"
              className="w-11 h-11 rounded-lg object-contain bg-slate-100 dark:bg-white/[0.06] shrink-0 border border-sky-200/60 dark:border-sky-300/20"
            />
            <span className="text-[12px] text-slate-700 dark:text-slate-300 flex-1 truncate">
              Image attached
            </span>
            <button
              type="button"
              onClick={() => setAttachedImage(null)}
              aria-label="Remove attached image"
              className="w-7 h-7 rounded-lg bg-slate-200/80 hover:bg-slate-300 dark:bg-white/10 dark:hover:bg-white/20 text-slate-700 dark:text-slate-200 flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <div className="flex items-end gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0] || null;
              e.target.value = '';
              void handleFilePicked(f);
            }}
          />

          <button
            type="button"
            onClick={() => {
              hapticTap();
              fileInputRef.current?.click();
            }}
            title="Upload photo"
            aria-label="Upload photo"
            className="w-9 h-9 rounded-xl bg-white/75 hover:bg-white dark:bg-white/[0.07] dark:hover:bg-white/[0.14] border border-sky-200/60 dark:border-sky-300/15 text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white flex items-center justify-center shrink-0 cursor-pointer transition-colors"
          >
            <ImagePlus className="w-4 h-4" />
          </button>

          {variant === 'panel' && onCaptureVideoFrame && (
            <button
              type="button"
              disabled={capturingFrame || streaming}
              onClick={() => void handleCaptureFrame()}
              title="Capture current video screen"
              aria-label="Capture current video screen"
              className="w-9 h-9 rounded-xl sr-surface text-[#0284c7] dark:text-[#38bdf8] flex items-center justify-center shrink-0 cursor-pointer transition-colors disabled:opacity-50"
            >
              <Camera className="w-4 h-4" />
            </button>
          )}

          <textarea
            ref={inputRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void sendMessage();
              }
            }}
            placeholder="Apna doubt likho..."
            className="flex-1 min-w-0 max-h-24 px-3 py-2 rounded-xl bg-white/80 dark:bg-white/[0.06] border border-sky-200/70 dark:border-sky-300/18 focus:border-[#0ea5e9] text-[13px] text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none resize-none leading-snug backdrop-blur-md"
          />

          {streaming ? (
            <button
              type="button"
              onClick={stopStreaming}
              aria-label="Stop response"
              className="w-9 h-9 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-600 dark:text-rose-300 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              disabled={!input.trim() && !attachedImage}
              onClick={() => void sendMessage()}
              aria-label="Send message"
              className="w-9 h-9 rounded-xl sa-btn-cyan disabled:opacity-40 flex items-center justify-center shrink-0 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
