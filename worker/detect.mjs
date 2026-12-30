import { PATTERNS } from './selectors.mjs';

const test = (pattern, text) => typeof text === 'string' && pattern.test(text);

export const isBlockText = (text) => test(PATTERNS.blockText, text);
export const isNetfunnelText = (text) => test(PATTERNS.netfunnelText, text);
export const isSoldOutText = (text) => test(PATTERNS.soldOutText, text);
export const isCommErrorText = (text) => test(PATTERNS.commErrorText, text);
export const isCredentialErrorText = (text) => test(PATTERNS.credentialErrorText, text);
