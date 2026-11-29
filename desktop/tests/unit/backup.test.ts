import { describe, expect, it } from 'vitest';
import { focusedId } from '../../src/main/backup';

describe('focusedId', () => {
  it('finds the focused node in a uiautomator dump', () => {
    const xml =
      '<hierarchy><node index="0" text="DO NOT BACK UP" resource-id="com.android.backupconfirm:id/button_deny" focused="false" bounds="[0,0][0,0]" />' +
      '<node index="1" text="BACK UP MY DATA" resource-id="com.android.backupconfirm:id/button_allow" class="android.widget.Button" focused="true" bounds="[0,0][0,0]" /></hierarchy>';
    expect(focusedId(xml)).toBe('com.android.backupconfirm:id/button_allow');
  });
  it('returns null when nothing is focused', () => {
    expect(focusedId('<node resource-id="a" focused="false" />')).toBeNull();
  });
});
