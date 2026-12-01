// The Photos and Files pickers, on the native packages (M3a): expo-image-picker (PHPicker, no full-library permission)
// and expo-document-picker. Wired in M3a; see projects/tearsheet-ios/harness/BUILD_M3A.md.
import type { MediaPicker } from '../imports/importFlow';
import { pickFiles, pickPhotos } from './modules';

export const nativePicker: MediaPicker = {
  async pickPhotos() {
    return pickPhotos(0);
  },
  async pickFiles() {
    return pickFiles();
  },
};
