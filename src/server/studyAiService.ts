import { GoogleGenAI, ThinkingLevel, type Content, type Part } from '@google/genai';

export interface StudyAiChatMessage {
  role: 'user' | 'model';
  text: string;
}

export interface StudyAiContext {
  source?: 'home' | 'player' | 'dpp';
  lectureTitle?: string;
  subtitle?: string;
  subject?: string;
  timestampLabel?: string;
  questionText?: string;
  slideTitle?: string;
}

export interface StudyAiStreamRequest {
  messages: StudyAiChatMessage[];
  context?: StudyAiContext;
  imageBase64?: string;
  imageMimeType?: string;
}

let cachedAiClient: GoogleGenAI | null = null;
let cachedApiKey = '';

function getAiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('AI Tutor is not configured yet. Please check GEMINI_API_KEY in Settings > Secrets.');
  }
  if (!cachedAiClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAiClient;
}

function buildSystemInstruction(ctx?: StudyAiContext): string {
  const contextLines: string[] = [];
  if (ctx?.lectureTitle) contextLines.push(`Current Lecture: ${ctx.lectureTitle}`);
  if (ctx?.subtitle) contextLines.push(`Batch / Chapter: ${ctx.subtitle}`);
  if (ctx?.subject) contextLines.push(`Subject: ${ctx.subject}`);
  if (ctx?.timestampLabel) contextLines.push(`Current Video Timestamp: ${ctx.timestampLabel}`);
  if (ctx?.slideTitle) contextLines.push(`Active Slide: ${ctx.slideTitle}`);
  if (ctx?.questionText) contextLines.push(`Active DPP Question:\n${ctx.questionText.slice(0, 1200)}`);

  const ctxBlock =
    contextLines.length > 0
      ? `\n\nActive Study Context (use this when the student refers to the current lecture or question):\n${contextLines.join('\n')}`
      : '';

  return [
    'You are Study Ace AI — a friendly, super-clear personal tutor for students.',
    'Language & Tone:',
    '- Automatically match the student\'s language and style naturally. If they write in Hinglish or Hindi, explain in super easy everyday Hinglish; if they write in English, explain in clean, simple English.',
    '- Explain tough concepts in the simplest possible language with relatable real-life examples.',
    'Formatting & Teaching Rules:',
    '- Use short, clean bullet points and bold headings so answers are effortless to read on mobile.',
    '- Show step-by-step math, physics, or chemistry working clearly with proper symbols (λ, ε₀, Δ, →, √, ², ³).',
    '- If a whiteboard screenshot or doubt photo is attached, read the exact question/equation carefully and solve or explain it step by step.',
    '- Keep answers concise, accurate, and encouraging.',
  ].join('\n') + ctxBlock;
}

export async function* streamStudyAiReply(
  req: StudyAiStreamRequest,
): AsyncGenerator<string, void, unknown> {
  const ai = getAiClient();

  const trimmedHistory = (Array.isArray(req.messages) ? req.messages : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'model') && typeof m.text === 'string' && m.text.trim())
    .slice(-14);

  if (trimmedHistory.length === 0) {
    throw new Error('Please type a question to ask Study Ace AI.');
  }

  const contents: Content[] = trimmedHistory.map((msg, idx) => {
    const isLastUser = idx === trimmedHistory.length - 1 && msg.role === 'user';
    const parts: Part[] = [];
    if (isLastUser && req.imageBase64 && req.imageBase64.length > 32) {
      const cleanedBase64 = req.imageBase64.replace(/^data:[^;]+;base64,/, '');
      const mimeType =
        req.imageMimeType && /^image\/(png|jpeg|jpg|webp|gif)$/i.test(req.imageMimeType)
          ? req.imageMimeType.replace('image/jpg', 'image/jpeg')
          : 'image/jpeg';
      parts.push({
        inlineData: {
          mimeType,
          data: cleanedBase64,
        },
      });
    }
    parts.push({ text: msg.text.trim().slice(0, 4000) });
    return {
      role: msg.role,
      parts,
    };
  });

  const stream = await ai.models.generateContentStream({
    model: 'gemini-4-hydrogen',
    contents,
    config: {
      systemInstruction: buildSystemInstruction(req.context),
      thinkingConfig: {
        thinkingLevel: ThinkingLevel.LOW,
      },
    },
  });

  for await (const chunk of stream) {
    const delta = chunk.text;
    if (delta) {
      yield delta;
    }
  }
}
