// The offer button of the share page (round 10): press in alone opens the sign-in view once; the button is not remounted by
// re-renders (a queue tick, the 250 ms poll, an app state change all re-render the page; a mount counter shows it).
import { createElement } from 'react';
import renderer, { act } from 'react-test-renderer';

import IgOfferButton from '../src/screens/IgOfferButton';

function setup() {
  const log: string[] = [];
  const opens: string[] = [];
  const state = { mounts: 0 };
  let opened = false;
  // the parent's guard: open once
  const onOpen = (source: 'press-in' | 'press') => {
    if (opened) return;
    opened = true;
    opens.push(source);
  };
  const props = () => ({ onOpen, log: (l: string) => log.push(l), appState: () => 'active', onMount: () => state.mounts++ });
  return { log, opens, state, props };
}

// react-test-renderer needs this flag for act()
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('IgOfferButton', () => {
  it('(a) press in alone opens the sign-in view (once), and the press that follows does not open it again', () => {
    const t = setup();
    let r!: renderer.ReactTestRenderer;
    act(() => {
      r = renderer.create(createElement(IgOfferButton, t.props()));
    });
    const pressable = r.root.findByProps({ accessibilityLabel: 'Sign in to Instagram' });
    act(() => pressable.props.onPressIn());
    expect(t.opens).toEqual(['press-in']);
    act(() => pressable.props.onPressOut());
    act(() => pressable.props.onPress());
    expect(t.opens).toEqual(['press-in']);
    expect(t.log).toEqual(['share page: sign-in press in, app active', 'share page: sign-in press out', 'share page: sign-in tapped']);
  });
  it('a press alone (no press in seen) opens it too; a touch cancel is logged', () => {
    const t = setup();
    let r!: renderer.ReactTestRenderer;
    act(() => {
      r = renderer.create(createElement(IgOfferButton, t.props()));
    });
    const pressable = r.root.findByProps({ accessibilityLabel: 'Sign in to Instagram' });
    act(() => pressable.props.onTouchCancel());
    act(() => pressable.props.onPress());
    expect(t.opens).toEqual(['press']);
    expect(t.log[0]).toBe('share page: sign-in touch cancelled');
  });
  it('(b) re-renders (queue tick, poll, app state change, a repeated link event) do not remount the button', () => {
    const t = setup();
    let r!: renderer.ReactTestRenderer;
    act(() => {
      r = renderer.create(createElement(IgOfferButton, t.props()));
    });
    for (let i = 0; i < 40; i++) {
      act(() => r.update(createElement(IgOfferButton, { ...t.props(), appState: () => (i % 2 ? 'inactive' : 'active') })));
    }
    expect(t.state.mounts).toBe(1);
  });
});
