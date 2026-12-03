// Round 9 (R8): go back to the app he shared from. The plan comes from src/core/returnTargets.ts (pure, tested).
// Each step is tried, then the app state is looked at after a short time: the app is no longer active = the step worked.
// Every try and its answer goes to the log of the Share report (kick.log).
import { AppState, Linking } from 'react-native';

import { nativeBackground } from '../../modules/tearsheet-background';
import { planReturn, type ReturnPlan, type ReturnStep } from '../core/returnTargets';

let probed = false;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const WAIT_MS = 350;

async function say(text: string): Promise<void> {
  try {
    await nativeBackground?.log('return: ' + text);
  } catch {
    /* no log is no fault */
  }
}

function label(step: ReturnStep): string {
  return step.method === 'scheme' ? `scheme ${step.url}` : `${step.method} ${step.bundleId}`;
}

/** Runs one step. Never throws. */
async function runStep(step: ReturnStep): Promise<string> {
  try {
    if (step.method === 'scheme') {
      await Linking.openURL(step.url);
      return 'opened';
    }
    if (!nativeBackground) return 'no native module';
    return await nativeBackground.returnToApp(step.bundleId, step.method);
  } catch (e) {
    return 'error: ' + String((e as Error)?.message ?? e).slice(0, 120);
  }
}

/** Goes back. Returns the label of the step that worked, or null. */
export async function returnToSource(host: string | undefined, src: string, link: string | null | undefined): Promise<string | null> {
  const plan: ReturnPlan = planReturn(host, src, link);
  await say(`plan: ${plan.reason}; steps: ${plan.steps.map(label).join(', ') || 'none'}`);
  if (!probed && nativeBackground) {
    probed = true;
    try {
      await nativeBackground.returnProbe(); // names of possible system calls, into the log (to choose the next method)
    } catch {
      /* ignore */
    }
  }
  for (const step of plan.steps) {
    const answer = await runStep(step);
    await sleep(WAIT_MS);
    const state = AppState.currentState;
    await say(`${label(step)} -> ${answer}; app state after ${WAIT_MS} ms: ${state}`);
    if (state !== 'active') return label(step);
  }
  await say('no step worked' + (plan.steps.length ? '' : ' (no step to try)'));
  return null;
}
