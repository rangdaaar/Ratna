export interface VidCloudBatch {
  batch_id: string;
  language?: string;
  exam?: string;
  name: string;
  byName?: string;
  photo?: string;
  class?: string;
  start_date?: string;
  end_date?: string;
  amount?: number;
}

export interface VidCloudSubject {
  _id: string;
  subject: string;
  slug: string;
  imageId?: {
    baseUrl?: string;
    key?: string;
  };
  teacherIds?: Array<{
    _id?: string;
    firstName?: string;
    lastName?: string;
    imageId?: {
      baseUrl?: string;
      key?: string;
    };
  }>;
  lectureCount?: number;
  tagCount?: number;
}

export interface VidCloudBatchDetails {
  _id: string;
  name: string;
  byName?: string;
  class?: string;
  exam?: string[];
  language?: string;
  startDate?: string;
  endDate?: string;
  fee?: {
    amount?: number;
    total?: number;
  };
  previewImage?: {
    baseUrl?: string;
    key?: string;
  };
  subjects?: VidCloudSubject[];
}

export interface VidCloudTopic {
  _id: string;
  name: string;
  slug: string;
  videos?: number;
  notes?: number;
  exercises?: number;
  lectureVideos?: number;
  DppNotes?: number;
  DppVideos?: number;
  _topicCategory?: 'chapter' | 'material';
}

export interface VidCloudAttachment {
  _id?: string;
  name?: string;
  baseUrl?: string;
  key?: string;
}

export interface VidCloudContentItem {
  _id: string;
  topic?: string;
  date?: string;
  urlType?: string;
  url?: string;
  teacherName?: string;
  teacherImage?: string;
  teachers?: Array<string | Record<string, unknown>>;
  videoDetails?: {
    _id?: string;
    id?: string;
    findKey?: string;
    name?: string;
    image?: string;
    duration?: string;
    videoUrl?: string;
    embedCode?: string;
  };
  homeworkIds?: Array<{
    _id?: string;
    topic?: string;
    note?: string;
    attachmentIds?: VidCloudAttachment[];
  }>;
  exerciseIds?: Array<{
    _id?: string;
    title?: string;
    questionsCount?: number;
    content?: Array<{
      _id?: string;
      exerciseId?: string;
    }>;
  }>;
  exerciseDetails?: {
    _id?: string;
    totalQuestions?: number;
    maxDuration?: number;
    totalMarks?: number;
  };
  isFree?: boolean;
}

export interface VidCloudBatchTest {
  _id: string;
  name: string;
  totalQuestions?: number;
  totalMarks?: number;
  maxDuration?: number;
  startTime?: string;
  endTime?: string;
  isPurchased?: boolean;
  isFree?: boolean;
  tag1?: string;
  tag2?: string;
  type?: string;
  testMode?: string;
}

export interface QuizQuestionOption {
  id: string;
  label: string;
  text: string;
  imageUrl?: string | null;
}

export interface QuizQuestionItem {
  id: string;
  questionNumber: number;
  type: string;
  positiveMarks: number;
  negativeMarks: number;
  text: string;
  imageUrl?: string | null;
  topicName?: string;
  solutionText?: string;
  solutionImageUrl?: string | null;
  correctOptionIds: string[];
  options: QuizQuestionOption[];
  pageNumber?: number;
  hasVisualPdf?: boolean;
}

export interface QuizSectionItem {
  id: string;
  name: string;
  questions: QuizQuestionItem[];
}

export interface VidCloudScheduleItem {
  _id: string;
  topic?: string;
  status?: string;
  date?: string;
  startTime?: string;
  endTime?: string;
  urlType?: string;
  url?: string;
  isDPPVideos?: boolean;
  isDPPNotes?: boolean;
  batchSubjectId?: string;
  teacherName?: string;
  teacherImage?: string;
  subjectId?: {
    _id?: string;
    name?: string;
    slug?: string;
  };
  tags?: Array<{
    _id?: string;
    name?: string;
    slug?: string;
  }>;
  videoDetails?: {
    _id?: string;
    id?: string;
    findKey?: string;
    name?: string;
    image?: string;
    duration?: string;
    videoUrl?: string;
  } | null;
}

export interface VidCloudBoardSlide {
  id: string;
  serialNumber: number;
  title: string;
  imageUrl: string;
  timeSec: number;
  hasTimestamp: boolean;
}

export interface WatchHistoryEntry {
  id: string;
  title: string;
  subtitle: string;
  image?: string;
  playUrl: string;
  watchedAt: string;
}
