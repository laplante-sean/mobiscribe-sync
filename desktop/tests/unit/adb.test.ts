import { describe, expect, it } from 'vitest';
import { parseBattery, parseDevices } from '../../src/main/adb';

describe('parseDevices', () => {
  it('parses adb devices -l (CRLF from adb.exe)', () => {
    const out =
      'List of devices attached\r\nABC0123456789       device product:E70P24_android model:WAVE device:E70P24_android transport_id:1\r\n\r\n';
    expect(parseDevices(out)).toEqual([
      { serial: 'ABC0123456789', state: 'device', props: { product: 'E70P24_android', model: 'WAVE', device: 'E70P24_android', transport_id: '1' } },
    ]);
  });
  it('handles unauthorized, empty, and daemon chatter', () => {
    expect(parseDevices('* daemon not running; starting now at tcp:5037\n* daemon started successfully\nList of devices attached\n\n')).toEqual([]);
    expect(parseDevices('List of devices attached\nABC123 unauthorized usb:1-1 transport_id:2\n')[0]).toMatchObject({ serial: 'ABC123', state: 'unauthorized' });
  });
});

describe('parseBattery', () => {
  it('reads level and charging', () => {
    const out = 'Current Battery Service state:\n  AC powered: false\n  USB powered: true\n  status: 2\n  level: 87\n  scale: 100\n';
    expect(parseBattery(out)).toEqual({ level: 87, charging: true });
  });
  it('not charging', () => {
    expect(parseBattery('  AC powered: false\n  USB powered: false\n  status: 3\n  level: 40\n')).toEqual({ level: 40, charging: false });
  });
});
