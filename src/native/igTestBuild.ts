// "Is this the CI test build?" Rewritten by scripts/ci-build-ios.sh ONLY for the simulator build of the cloud tests.
// The committed text (and so the published .ipa) says false: the test host override (settings.testHost) is then ignored.
// A Jest test and the device step of ci-build-ios.sh check that the committed text is the false one.
export const IG_TEST_BUILD: boolean = false;
export const IG_TEST_MARK: string = '';
