import type { Express, Request, Response } from 'express';
import {
  ALLOWED_CONTENT_TYPES,
  pwApiService,
  sanitizeIdentifier,
} from './pwApiService.ts';

export function registerPwRoutes(app: Express): void {
  // 1. PW API Health, Connectivity, Cache & Token Diagnostics (no secrets exposed)
  app.get('/api/pw/status', (_req: Request, res: Response) => {
    res.json(pwApiService.getStatus());
  });

  // 2. Courses & Exam Categories (rolexcoderz.in/api/?get=courses + PW catalog exams)
  app.get('/api/pw/courses', async (_req: Request, res: Response) => {
    try {
      const result = await pwApiService.getCourses();
      res.json(result);
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to fetch courses',
      });
    }
  });

  app.get('/api/pw/courses/:courseId', async (req: Request, res: Response) => {
    const courseId = sanitizeIdentifier(req.params.courseId);
    if (!courseId) {
      res.status(400).json({ success: false, error: 'Invalid courseId parameter' });
      return;
    }
    const result = await pwApiService.getCourseDetail(courseId);
    res.status(result.success ? 200 : 502).json(result);
  });

  // 3. PW Batches List (paginated, searchable, filterable by exam / class / language / ids)
  app.get('/api/pw/batches', async (req: Request, res: Response) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const exam = typeof req.query.exam === 'string' ? req.query.exam : '';
      const classLevel = typeof req.query.class === 'string' ? req.query.class : '';
      const language = typeof req.query.language === 'string' ? req.query.language : '';
      const idsRaw = typeof req.query.ids === 'string' ? req.query.ids : '';
      const ids = idsRaw
        ? idsRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 24));

      const result = await pwApiService.getBatches({
        q,
        exam,
        classLevel,
        language,
        ids,
        page,
        limit,
      });
      res.json(result);
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to load PW batches',
      });
    }
  });

  // 4. Batch Details (with automatic combo batch subject resolution)
  app.get('/api/pw/batches/:batchId', async (req: Request, res: Response) => {
    const batchId = sanitizeIdentifier(req.params.batchId);
    if (!batchId) {
      res.status(400).json({ success: false, error: 'Invalid batchId parameter' });
      return;
    }
    try {
      const result = await pwApiService.getBatchDetails(batchId);
      if (!result.success || !result.data) {
        res.status(404).json({ success: false, error: 'Batch details not found' });
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to load batch details',
      });
    }
  });

  // 5. Batch Subjects
  app.get('/api/pw/batches/:batchId/subjects', async (req: Request, res: Response) => {
    const batchId = sanitizeIdentifier(req.params.batchId);
    if (!batchId) {
      res.status(400).json({ success: false, error: 'Invalid batchId parameter' });
      return;
    }
    try {
      const result = await pwApiService.getSubjects(batchId);
      if (!result.success) {
        res.status(404).json(result);
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to load subjects',
      });
    }
  });

  // 6. Chapters / Topics (paginated)
  const handleChapters = async (req: Request, res: Response) => {
    const batchId = sanitizeIdentifier(req.params.batchId);
    const subjectSlug = sanitizeIdentifier(req.params.subjectSlug);
    if (!batchId || !subjectSlug) {
      res.status(400).json({ success: false, error: 'Invalid batchId or subjectSlug' });
      return;
    }
    const page = Math.max(1, Number(req.query.page) || 1);
    try {
      const result = await pwApiService.getChapters(batchId, subjectSlug, page);
      res.status(result.success ? 200 : 502).json(result);
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to load chapters',
      });
    }
  };
  app.get('/api/pw/batches/:batchId/subjects/:subjectSlug/chapters', handleChapters);
  app.get('/api/pw/batches/:batchId/subjects/:subjectSlug/topics', handleChapters);

  // 7. Lectures & Contents (videos, notes, DppNotes, DppVideos, exercises)
  const handleLectures = async (req: Request, res: Response) => {
    const batchId = sanitizeIdentifier(req.params.batchId);
    const subjectSlug = sanitizeIdentifier(req.params.subjectSlug);
    if (!batchId || !subjectSlug) {
      res.status(400).json({ success: false, error: 'Invalid batchId or subjectSlug' });
      return;
    }
    const rawType = typeof req.query.contentType === 'string' ? req.query.contentType.trim() : 'videos';
    if (!ALLOWED_CONTENT_TYPES.has(rawType)) {
      res.status(400).json({
        success: false,
        error: `Unsupported contentType. Allowed: ${Array.from(ALLOWED_CONTENT_TYPES).join(', ')}`,
      });
      return;
    }
    const tag = typeof req.query.tag === 'string'
      ? req.query.tag.trim()
      : typeof req.query.chapter === 'string'
        ? req.query.chapter.trim()
        : '';
    const page = Math.max(1, Number(req.query.page) || 1);
    try {
      const result = await pwApiService.getLectures(batchId, subjectSlug, {
        tag,
        contentType: rawType,
        page,
      });
      res.status(result.success ? 200 : 502).json(result);
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to load lectures',
      });
    }
  };
  app.get('/api/pw/batches/:batchId/subjects/:subjectSlug/lectures', handleLectures);
  app.get('/api/pw/batches/:batchId/subjects/:subjectSlug/contents', handleLectures);

  // 8. Lecture / Schedule Details (with saved PDF enrichment & CloudFront normalization)
  app.get('/api/pw/batches/:batchId/subjects/:subjectSlug/lectures/:scheduleId', async (req: Request, res: Response) => {
    const batchId = sanitizeIdentifier(req.params.batchId);
    const subjectSlug = sanitizeIdentifier(req.params.subjectSlug);
    const scheduleId = sanitizeIdentifier(req.params.scheduleId);
    if (!batchId || !subjectSlug || !scheduleId) {
      res.status(400).json({ success: false, error: 'Invalid batchId, subjectSlug, or scheduleId' });
      return;
    }
    try {
      const result = await pwApiService.getLectureDetails(batchId, subjectSlug, scheduleId);
      res.status(result.success ? 200 : 404).json(result);
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to load lecture details',
      });
    }
  });

  // 9. Lecture Slides & Timeline
  app.get(
    '/api/pw/batches/:batchId/subjects/:subjectSlug/lectures/:scheduleId/slides',
    async (req: Request, res: Response) => {
      const batchId = sanitizeIdentifier(req.params.batchId);
      const subjectSlug = sanitizeIdentifier(req.params.subjectSlug);
      const scheduleId = sanitizeIdentifier(req.params.scheduleId);
      if (!batchId || !subjectSlug || !scheduleId) {
        res.status(400).json({ success: false, error: 'Invalid batchId, subjectSlug, or scheduleId' });
        return;
      }
      try {
        const result = await pwApiService.getLectureSlides(batchId, subjectSlug, scheduleId);
        res.json(result);
      } catch (err) {
        res.status(502).json({
          success: false,
          slides: [],
          timeline: [],
          error: err instanceof Error ? err.message : 'Failed to load slides',
        });
      }
    },
  );

  // 10. Chapter DPP (RolexCoderz PWx get_dpp + DppNotes/DppVideos/exercises)
  app.get(
    '/api/pw/batches/:batchId/subjects/:subjectSlug/chapters/:chapterId/dpp',
    async (req: Request, res: Response) => {
      const batchId = sanitizeIdentifier(req.params.batchId);
      const subjectSlug = sanitizeIdentifier(req.params.subjectSlug);
      const chapterId = sanitizeIdentifier(req.params.chapterId);
      if (!batchId || !subjectSlug || !chapterId) {
        res.status(400).json({ success: false, error: 'Invalid batchId, subjectSlug, or chapterId' });
        return;
      }
      try {
        const result = await pwApiService.getChapterDpp(batchId, subjectSlug, chapterId);
        res.json(result);
      } catch (err) {
        res.status(502).json({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to load chapter DPP',
        });
      }
    },
  );

  // 11. Batch Saved PDFs & Class Notes (LIVE via rolexcoderz.in/PWx/?action=get_saved_pdfs)
  app.get('/api/pw/batches/:batchId/saved-pdfs', async (req: Request, res: Response) => {
    const batchId = sanitizeIdentifier(req.params.batchId);
    if (!batchId) {
      res.status(400).json({ success: false, error: 'Invalid batchId parameter' });
      return;
    }
    const subjectId = typeof req.query.subjectId === 'string' ? req.query.subjectId : '';
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    try {
      const result = await pwApiService.getSavedPdfs(batchId, { subjectId, page, limit });
      res.json(result);
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to load saved PDFs',
      });
    }
  });

  // 12. Today's Schedule
  app.get('/api/pw/batches/:batchId/todays-schedule', async (req: Request, res: Response) => {
    const batchId = sanitizeIdentifier(req.params.batchId);
    if (!batchId) {
      res.status(400).json({ success: false, error: 'Invalid batchId parameter' });
      return;
    }
    try {
      const result = await pwApiService.getTodaysSchedule(batchId);
      res.json(result);
    } catch (err) {
      res.status(502).json({
        success: false,
        data: [],
        error: err instanceof Error ? err.message : 'Failed to load todays schedule',
      });
    }
  });

  // 13. Dynamic Authorized Video Stream URL Resolution + Quality Ladder + Expired URL Refresh
  const handleVideoStream = async (req: Request, res: Response) => {
    const src = req.method === 'POST' && req.body && typeof req.body === 'object' ? req.body : req.query;
    const batchId = sanitizeIdentifier(String(src.batchId || src.batch_id || ''));
    const subjectId = sanitizeIdentifier(String(src.subjectId || src.subject_id || ''));
    const scheduleId = sanitizeIdentifier(String(src.scheduleId || src.schedule_id || src.videoId || src.video_id || src.child_id || ''));
    const lectureId = sanitizeIdentifier(String(src.lectureId || src.lecture_id || src.videoDetailsId || scheduleId));
    const fresh = String(src.fresh || '') === '1' || src.fresh === true;
    const inspectQualities = String(src.inspectQualities ?? '1') !== '0';
    const videoUrl = typeof src.videoUrl === 'string' ? src.videoUrl.trim() : typeof src.video_url === 'string' ? src.video_url.trim() : '';
    const videoType = typeof src.videoType === 'string' ? src.videoType.trim() : typeof src.video_type === 'string' ? src.video_type.trim() : '';
    const title = typeof src.title === 'string' ? src.title.trim() : '';
    const poster = typeof src.poster === 'string' ? src.poster.trim() : '';
    const duration = typeof src.duration === 'string' ? src.duration.trim() : '';

    if (!batchId || !scheduleId) {
      res.status(400).json({
        ok: false,
        error: 'batchId and scheduleId (or videoId) are required.',
      });
      return;
    }

    const ua =
      typeof req.headers['user-agent'] === 'string' && req.headers['user-agent'].trim()
        ? req.headers['user-agent']
        : undefined;

    try {
      const result = await pwApiService.resolveVideoStream({
        batchId,
        subjectId: subjectId || undefined,
        scheduleId,
        lectureId: lectureId || undefined,
        videoUrl: videoUrl || undefined,
        videoType: videoType || undefined,
        title: title || undefined,
        poster: poster || undefined,
        duration: duration || undefined,
        fresh,
        inspectQualities,
        userAgent: ua,
      });
      res.status(result.ok ? 200 : 502).json(result);
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to resolve video stream',
      });
    }
  };
  app.get('/api/pw/video/stream', handleVideoStream);
  app.post('/api/pw/video/stream', handleVideoStream);

  // 14. Parallel Stream Prewarming
  app.post('/api/pw/video/prewarm', async (req: Request, res: Response) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const validItems = items
      .filter((it: unknown): it is Record<string, unknown> => Boolean(it && typeof it === 'object'))
      .slice(0, 6)
      .map((it: Record<string, unknown>) => ({
        batchId: sanitizeIdentifier(String(it.batchId || it.batch_id || '')),
        subjectId: sanitizeIdentifier(String(it.subjectId || it.subject_id || '')),
        scheduleId: sanitizeIdentifier(String(it.scheduleId || it.schedule_id || it.videoId || '')),
        lectureId: sanitizeIdentifier(String(it.lectureId || it.lecture_id || it.scheduleId || '')),
      }))
      .filter((it: { batchId: string; scheduleId: string }) => Boolean(it.batchId && it.scheduleId));

    if (validItems.length === 0) {
      res.json({ ok: true, warmed: 0, results: {} });
      return;
    }

    const results: Record<string, unknown> = {};
    let idx = 0;
    const worker = async () => {
      while (idx < validItems.length) {
        const my = validItems[idx];
        idx += 1;
        const resolved = await pwApiService
          .resolveVideoStream({
            ...my,
            inspectQualities: false,
          })
          .catch(() => null);
        if (resolved?.ok) {
          results[`${my.batchId}:${my.scheduleId}`] = resolved;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, validItems.length) }, () => worker()));
    res.json({ ok: true, warmed: Object.keys(results).length, results });
  });
}
