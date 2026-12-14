// The Keystatic half of the fire alarm test page: steps, call points, video.
// Split out so `log.ts` stays testable without the CMS.

import { createReader } from '@keystatic/core/reader';
import keystaticConfig from '../../../keystatic.config';
import { cached, CONFIG_TTL_MS } from '../booking/cache.ts';
import type { CallPoint } from './log.ts';

export interface FireTestContent {
  intro: string;
  testDay: string;
  videoUrl: string;
  beforeYouStart: string;
  steps: { title: string; body: string }[];
  passCriteria: string;
  ifProblem: string;
  callPoints: CallPoint[];
}

export function getContent(): Promise<FireTestContent> {
  return cached('firetest|content', CONFIG_TTL_MS, async () => {
    const reader = createReader(process.cwd(), keystaticConfig);
    const e = await reader.singletons.fireAlarmTest.read();
    if (!e) throw new Error('src/content/fire-alarm-test.yaml is missing');
    return {
      intro: e.intro, testDay: e.testDay || 'Fridays', videoUrl: e.videoUrl,
      beforeYouStart: e.beforeYouStart,
      steps: e.steps.map((s) => ({ title: s.title, body: s.body })),
      passCriteria: e.passCriteria, ifProblem: e.ifProblem,
      callPoints: e.callPoints
        .map((c) => ({ no: c.no.trim(), location: c.location.trim(), area: c.area }))
        .filter((c) => c.no && c.location),
    };
  });
}
