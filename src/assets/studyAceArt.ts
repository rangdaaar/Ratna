import avatarBoy1 from './images/studyace_avatar_boy1_1797902519129.jpg';
import avatarBoy2 from './images/studyace_avatar_boy2_1797902519711.jpg';
import avatarGirl from './images/studyace_avatar_girl_1797902519134.jpg';
import batchCover from './images/studyace_batch_cover_1797902521411.jpg';
import downloadsHero from './images/studyace_downloads_hero_1797902519562.jpg';
import pandaHero from './images/studyace_panda_hero_1797902518040.jpg';

export const PANDA_HERO_ART = pandaHero;
export const DOWNLOADS_HERO_ART = downloadsHero;
export const AVATAR_BOY_1 = avatarBoy1;
export const AVATAR_BOY_2 = avatarBoy2;
export const AVATAR_GIRL = avatarGirl;
export const BATCH_COVER_ART = batchCover;

const AVATAR_POOL = [avatarBoy1, avatarBoy2, avatarGirl] as const;

export function pickStudentAvatar(seed: string): string {
  const str = (seed || 'student').trim().toLowerCase();
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return AVATAR_POOL[hash % AVATAR_POOL.length];
}
