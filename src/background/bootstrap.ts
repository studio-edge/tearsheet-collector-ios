// Runs at the start of the JavaScript, before any screen.
// 1. A background task "tearsheet-drain" (BGTaskScheduler, about every 15 minutes at iOS's choice) drains the queue.
// 2. When iOS starts the app in the background (a background transfer or the Share Extension kick ended),
//    this file runs the chain at once: read the share records, resolve, download, hash, upload.
//    Then it hands the iOS completion handler back (releaseBackground) so the app can suspend again.
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { AppState } from 'react-native';

import { nativeBackground } from '../../modules/tearsheet-background';
import { core } from '../native/core';

export const DRAIN_TASK = 'tearsheet-drain';

/** One bounded run of the chain: init, one tick, then release the iOS handler. */
export async function drain(maxMs: number): Promise<void> {
  try {
    await core.init();
    await Promise.race([core.tick(), new Promise<void>((r) => setTimeout(r, maxMs))]);
  } finally {
    try {
      await nativeBackground?.releaseBackground();
    } catch {
      /* the native side releases the handler by itself after a time limit */
    }
  }
}

TaskManager.defineTask(DRAIN_TASK, async () => {
  try {
    await drain(25_000);
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

BackgroundTask.registerTaskAsync(DRAIN_TASK, { minimumInterval: 15 }).catch(() => undefined);

if (AppState.currentState === 'background') {
  // Started by iOS without the user: do the work now, then give the time back.
  drain(20_000).catch(() => undefined);
}
