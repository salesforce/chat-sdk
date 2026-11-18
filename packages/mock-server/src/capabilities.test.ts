import { describe, expect, it } from 'vitest';
import { isSupportedCapabilitiesVersion } from './capabilities';

describe('isSupportedCapabilitiesVersion', () => {
  it.each(['1', '62', '63', '65', 65])('accepts %j', (value) => {
    expect(isSupportedCapabilitiesVersion(value)).toBe(true);
  });

  it.each(['0', '2', '64', '66', '', 'latest', undefined, null, {}])('rejects %j', (value) => {
    expect(isSupportedCapabilitiesVersion(value)).toBe(false);
  });
});
