import type { ReactNode } from 'react';

function SkeletonWrapper({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={className}>{children}</div>;
}

export function StudyHubSkeleton() {
  return (
    <SkeletonWrapper className="flex flex-col gap-3">
      {/* Main Today's Class Card */}
      <div className="sr-card rounded-[12px] p-3 flex flex-col gap-3">
        <div className="h-[38px] w-full rounded-[9px] sr-surface px-3 flex items-center justify-between">
          <div className="h-3.5 w-36 rounded-[5px] sa-skeleton-block" />
          <div className="h-3.5 w-3.5 rounded-[4px] sa-skeleton-block" />
        </div>

        <div className="h-4 w-24 rounded-[5px] sa-skeleton-block" />

        <div className="flex gap-2.5 overflow-hidden">
          {[0, 1, 2].map((idx) => (
            <div
              key={idx}
              className="w-[175px] shrink-0 rounded-[10px] border border-slate-200/75 dark:border-sky-300/15 overflow-hidden"
            >
              <div className="p-2 pb-0">
                <div className="w-full h-[88px] rounded-t-[7px] sa-skeleton-block" />
              </div>
              <div className="px-2.5 py-2.5 flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="h-5 w-16 rounded-[5px] sa-skeleton-block" />
                  <div className="h-3.5 w-12 rounded-[5px] sa-skeleton-block" />
                </div>
                <div className="h-px w-full bg-slate-200/70 dark:bg-sky-300/12" />
                <div className="h-3.5 w-16 rounded-[5px] mx-auto sa-skeleton-block" />
              </div>
            </div>
          ))}
        </div>

        <div className="h-[36px] w-36 rounded-[9px] mx-auto sa-skeleton-block" />
      </div>

      {/* Watch History Card Skeleton */}
      <div className="sr-card rounded-[12px] p-3 flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="h-4 w-28 rounded-[5px] sa-skeleton-block" />
          <div className="h-3.5 w-12 rounded-[5px] sa-skeleton-block" />
        </div>
        <div className="flex gap-2.5 overflow-hidden">
          {[0, 1, 2].map((idx) => (
            <div
              key={idx}
              className="w-[180px] shrink-0 rounded-[10px] border border-slate-200/75 dark:border-sky-300/15 p-2.5 flex flex-col gap-2"
            >
              <div className="w-full h-[86px] rounded-[7px] sa-skeleton-block" />
              <div className="h-3.5 w-5/6 rounded-[5px] sa-skeleton-block" />
              <div className="h-3 w-1/2 rounded-[5px] sa-skeleton-block" />
            </div>
          ))}
        </div>
      </div>
    </SkeletonWrapper>
  );
}

export function BatchSkeletonGrid({ count = 4 }: { count?: number }) {
  return (
    <SkeletonWrapper className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="sr-card rounded-[12px] p-3 flex flex-col gap-2.5"
        >
          <div className="h-4 w-36 rounded-[5px] sa-skeleton-block" />
          <div className="aspect-[16/9] w-full rounded-[8px] sa-skeleton-block" />
          <div className="h-3 w-1/2 rounded-[5px] sa-skeleton-block" />
          <div className="h-3.5 w-3/4 rounded-[5px] sa-skeleton-block" />
          <div className="grid grid-cols-2 gap-2 pt-0.5">
            <div className="h-[34px] rounded-[8px] sa-skeleton-block" />
            <div className="h-[34px] rounded-[8px] sa-skeleton-block" />
          </div>
        </div>
      ))}
    </SkeletonWrapper>
  );
}

export function ListSkeletonRows({ count = 5 }: { count?: number }) {
  return (
    <SkeletonWrapper className="flex flex-col gap-2.5">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="sr-card rounded-[11px] p-3 flex items-center gap-3"
        >
          <div className="w-10 h-10 rounded-[9px] shrink-0 sa-skeleton-block" />
          <div className="min-w-0 flex-1 flex flex-col gap-1.5">
            <div className="h-3.5 w-3/4 rounded-[5px] sa-skeleton-block" />
            <div className="h-3 w-1/3 rounded-[5px] sa-skeleton-block" />
          </div>
        </div>
      ))}
    </SkeletonWrapper>
  );
}

export function ChapterSkeletonRows({ count = 5 }: { count?: number }) {
  return (
    <SkeletonWrapper className="flex flex-col gap-2.5">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="sr-card rounded-[11px] p-3 flex items-stretch gap-2.5"
        >
          <span className="w-[3px] rounded-full bg-[#0ea5e9]/60 shrink-0" />
          <div className="min-w-0 flex-1 flex flex-col gap-2">
            <div className="h-3.5 w-2/3 rounded-[5px] sa-skeleton-block" />
            <div className="h-3 w-44 rounded-[5px] sa-skeleton-block" />
          </div>
        </div>
      ))}
    </SkeletonWrapper>
  );
}

export function LectureSkeletonGrid({ count = 4 }: { count?: number }) {
  return (
    <SkeletonWrapper className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="sr-card rounded-[12px] overflow-hidden"
        >
          <div className="aspect-video w-full sa-skeleton-block" />
          <div className="p-3 flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="h-3 w-16 rounded-[4px] sa-skeleton-block" />
              <div className="h-3 w-14 rounded-[4px] sa-skeleton-block" />
            </div>
            <div className="h-3.5 w-5/6 rounded-[5px] sa-skeleton-block" />
          </div>
        </div>
      ))}
    </SkeletonWrapper>
  );
}

export function NotesSkeletonGrid({ count = 4 }: { count?: number }) {
  return (
    <SkeletonWrapper className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="sr-card rounded-[11px] p-3 flex flex-col gap-2.5"
        >
          <div className="h-3.5 w-4/5 rounded-[5px] sa-skeleton-block" />
          <div className="h-3 w-1/2 rounded-[5px] sa-skeleton-block" />
          <div className="h-px w-full bg-slate-200/70 dark:bg-sky-300/12" />
          <div className="flex items-center justify-between">
            <div className="w-8 h-8 rounded-[7px] sa-skeleton-block" />
            <div className="w-8 h-8 rounded-[7px] sa-skeleton-block" />
          </div>
        </div>
      ))}
    </SkeletonWrapper>
  );
}
