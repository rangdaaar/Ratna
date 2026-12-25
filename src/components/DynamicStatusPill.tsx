import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

export interface StatusPillState {
  id: number;
  kind: 'loading' | 'success' | 'error';
  message: string;
}

interface DynamicStatusPillProps {
  status: StatusPillState | null;
}

export function DynamicStatusPill({ status }: DynamicStatusPillProps) {
  return (
    <div className="pointer-events-none fixed top-3.5 left-1/2 -translate-x-1/2 z-[220] flex justify-center w-auto max-w-[92vw]">
      <AnimatePresence mode="wait">
        {status && (
          <motion.div
            key={`${status.kind}_${status.id}`}
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.14, ease: 'easeOut' }}
            className="bg-white/78 dark:bg-[#0a1322]/78 backdrop-blur-xl border border-white/85 dark:border-sky-300/20 shadow-lg flex items-center gap-2 px-3.5 py-2 rounded-full"
          >
            {status.kind === 'loading' && (
              <Loader2 className="w-3.5 h-3.5 text-[#0ea5e9] animate-spin shrink-0" />
            )}
            {status.kind === 'success' && (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
            )}
            {status.kind === 'error' && (
              <AlertCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
            )}
            <span className="text-[12px] font-semibold tracking-tight text-slate-900 dark:text-white whitespace-nowrap truncate max-w-[76vw]">
              {status.message}
            </span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
