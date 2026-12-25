import { AnimatePresence, motion } from 'motion/react';
import { useEffect } from 'react';
import { StudyAiChatView, type StudyAiContext } from './StudyAiChatView';

interface StudyAiModalProps {
  open: boolean;
  context?: StudyAiContext;
  initialPrompt?: string | null;
  onConsumeInitialPrompt?: () => void;
  onClose: () => void;
}

export function StudyAiModal({
  open,
  context,
  initialPrompt,
  onConsumeInitialPrompt,
  onClose,
}: StudyAiModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
          onClick={onClose}
          className="fixed inset-0 z-[125] bg-slate-950/50 backdrop-blur-md flex items-end sm:items-center justify-center p-2 sm:p-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 10 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[580px] h-[min(80vh,640px)] rounded-2xl hex-glass-popover shadow-2xl overflow-hidden flex flex-col"
          >
            <StudyAiChatView
              variant="modal"
              context={context}
              initialPrompt={initialPrompt}
              onConsumeInitialPrompt={onConsumeInitialPrompt}
              onClose={onClose}
            />
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
