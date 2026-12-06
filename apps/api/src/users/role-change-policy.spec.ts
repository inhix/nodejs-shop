import { describe, expect, it } from 'vitest';

import { hasPermission, PERMISSIONS } from './permissions.js';
import { roleChangeRefusal } from './role-change-policy.js';
import type { RoleChangeFacts } from './role-change-policy.js';

describe('permissions', () => {
  it('give admins every permission and customers none', () => {
    for (const permission of PERMISSIONS) {
      expect(hasPermission('admin', permission)).toBe(true);
      expect(hasPermission('customer', permission)).toBe(false);
    }
  });

  it('do not let staff manage users', () => {
    expect(hasPermission('staff', 'users:manage')).toBe(false);
  });
});

describe('roleChangeRefusal', () => {
  const allowed: RoleChangeFacts = {
    actorId: 'actor',
    actorCanManage: true,
    target: { id: 'target', role: 'customer' },
    newRole: 'staff',
    adminCount: 1,
  };

  it('allows a manager to change someone else’s role', () => {
    expect(roleChangeRefusal(allowed)).toBeUndefined();
  });

  it('refuses changing one’s own role, even for a manager', () => {
    expect(roleChangeRefusal({ ...allowed, target: { id: 'actor', role: 'admin' } })).toBe(
      'own_role',
    );
  });

  it('refuses an actor who lost the permission since the request was authorized', () => {
    expect(roleChangeRefusal({ ...allowed, actorCanManage: false })).toBe('forbidden');
  });

  it('reports an unknown user', () => {
    expect(roleChangeRefusal({ ...allowed, target: undefined })).toBe('not_found');
  });

  it('refuses demoting the last admin', () => {
    const lastAdmin = { ...allowed, target: { id: 'target', role: 'admin' as const } };
    expect(roleChangeRefusal({ ...lastAdmin, adminCount: 1 })).toBe('last_admin');
    expect(roleChangeRefusal({ ...lastAdmin, adminCount: 2 })).toBeUndefined();
    expect(roleChangeRefusal({ ...lastAdmin, newRole: 'admin', adminCount: 1 })).toBeUndefined();
  });
});
