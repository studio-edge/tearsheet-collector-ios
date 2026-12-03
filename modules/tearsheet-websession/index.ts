// JavaScript side of the local native module "TearsheetWebSession" (Swift: ios/TearsheetWebSessionModule.swift).
// Null when the module is not linked (Jest, a build without it).
import { requireOptionalNativeModule } from 'expo';

export interface TearsheetWebSessionNative {
  /** Removes all web site data of the default store; gives the number of cookies left. */
  removeAllSiteData(): Promise<number>;
  /** The number of cookies (a count only). */
  cookieCount(): Promise<number>;
}

export const nativeWebSession: TearsheetWebSessionNative | null = requireOptionalNativeModule<TearsheetWebSessionNative>('TearsheetWebSession');
