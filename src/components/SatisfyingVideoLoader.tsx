import { Play } from 'lucide-react';

interface LoaderProps {
  extracting: boolean;
  title?: string;
  compact?: boolean;
}

/**
 * Glowing purple-indigo circular play ring with spinning arc, "Please Wait...",
 * 3 bouncing dots, and animated gradient progress bar matching reference player loader.
 */
export function SatisfyingVideoLoader({ extracting, compact = false }: LoaderProps) {
  if (compact) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 pointer-events-none select-none px-4">
        <div className="relative w-16 h-16 flex items-center justify-center">
          <div className="absolute inset-0 rounded-full bg-[#635bff]/30 blur-xl" />
          <div
            className="absolute inset-0 rounded-full border-[2.5px] border-white/10 border-t-[#7c5cff] border-r-[#22d3ee] animate-spin"
            style={{ animationDuration: '0.85s' }}
          />
          <div className="w-12 h-12 rounded-full bg-gradient-to-br from-[#635bff] to-[#8b5cf6] shadow-[0_0_24px_rgba(99,91,255,0.65)] flex items-center justify-center">
            <Play className="w-5 h-5 text-white fill-white ml-0.5" />
          </div>
        </div>
        <div className="flex flex-col items-center gap-1.5">
          <p className="font-display text-[15px] font-extrabold text-white tracking-tight">
            {extracting ? 'Please Wait...' : 'Buffering...'}
          </p>
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-[#22d3ee] sa-bouncy-dot" style={{ animationDelay: '0ms' }} />
            <span className="w-2 h-2 rounded-full bg-[#635bff] sa-bouncy-dot" style={{ animationDelay: '160ms' }} />
            <span className="w-2 h-2 rounded-full bg-[#8b5cf6] sa-bouncy-dot" style={{ animationDelay: '320ms' }} />
          </div>
        </div>
        <div className="w-40 h-1 rounded-full bg-white/12 overflow-hidden">
          <div className="h-full w-2/5 rounded-full bg-gradient-to-r from-[#635bff] via-[#8b5cf6] to-[#22d3ee] sa-indeterminate-bar" />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center gap-4 text-center select-none px-6 py-8">
      <div className="relative w-20 h-20 flex items-center justify-center">
        <div className="absolute inset-0 rounded-full bg-[#635bff]/35 blur-2xl" />
        <div
          className="absolute inset-0 rounded-full border-[3px] border-white/10 border-t-[#8b5cf6] border-r-[#22d3ee] animate-spin"
          style={{ animationDuration: '0.85s' }}
        />
        <div className="w-14 h-14 rounded-full bg-gradient-to-br from-[#635bff] to-[#8b5cf6] shadow-[0_0_28px_rgba(99,91,255,0.7)] flex items-center justify-center">
          <Play className="w-6 h-6 text-white fill-white ml-0.5" />
        </div>
      </div>
      <div className="flex flex-col items-center gap-2">
        <p className="font-display text-[19px] font-extrabold text-white tracking-tight">
          {extracting ? 'Please Wait...' : 'Buffering...'}
        </p>
        <div className="flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-full bg-[#22d3ee] sa-bouncy-dot" style={{ animationDelay: '0ms' }} />
          <span className="w-2.5 h-2.5 rounded-full bg-[#635bff] sa-bouncy-dot" style={{ animationDelay: '160ms' }} />
          <span className="w-2.5 h-2.5 rounded-full bg-[#8b5cf6] sa-bouncy-dot" style={{ animationDelay: '320ms' }} />
        </div>
      </div>
      <div className="w-52 h-1.5 rounded-full bg-white/12 overflow-hidden">
        <div className="h-full w-2/5 rounded-full bg-gradient-to-r from-[#635bff] via-[#8b5cf6] to-[#22d3ee] sa-indeterminate-bar" />
      </div>
    </div>
  );
}
