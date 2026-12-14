import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createSeedState, DormitoryStore, getAuthorizedAdminEmail } from './store';
import { formatSupabaseAuthError } from '../src/lib/supabase';

function makeTempDbPath(): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arcis-store-test-'));
  return { dir, file: path.join(dir, 'test-db.json') };
}

test('createSeedState starts with zero sample properties, rooms, tenants, bills, or notices', () => {
  const seed = createSeedState();
  assert.equal(seed.dormitelles?.length, 0);
  assert.equal(seed.rooms.length, 0);
  assert.equal(seed.roomUtilities.length, 0);
  assert.equal(seed.tenants.length, 0);
  assert.equal(seed.leases.length, 0);
  assert.equal(seed.invoices.length, 0);
  assert.equal(seed.payments.length, 0);
  assert.equal(seed.paymentProofs?.length, 0);
  assert.equal(seed.tickets.length, 0);
  assert.equal(seed.inquiries.length, 0);
  assert.equal(seed.announcements?.length, 0);
  assert.equal(seed.notifications.length, 0);
  assert.equal(seed.auditLogs?.length, 0);

  // Admin account placeholder + core config retained
  assert.equal(seed.profiles.length, 1);
  assert.equal(seed.profiles[0].role, 'admin');
  assert.equal(seed.profiles[0].email, getAuthorizedAdminEmail());
  assert.equal(seed.utilities.length, 5);
  assert.equal(seed.paymentMethods?.length, 3);
});

test('DormitoryStore persists uploaded photoUrl for Dormitelle, Room, and Announcement', () => {
  const { dir, file } = makeTempDbPath();
  try {
    const testStore = new DormitoryStore(file);

    const dorm = testStore.createDormitelle({
      name: 'Central Dormitelle',
      address: 'Brgy. Central, City of Mati, Davao Oriental',
      propertyCategory: 'boarding_house',
      rateBasis: 'per_head',
      defaultMonthlyRate: 1800,
      defaultCapacity: 4,
      defaultSecurityDeposit: 1800,
      description: 'Clean boarding rooms near downtown.',
      latitude: 6.9551,
      longitude: 126.2166,
      photoUrl: '/uploads/rooms/dorm-cover.png',
    });
    assert.equal(dorm.photoUrl, '/uploads/rooms/dorm-cover.png');

    // Room with explicit uploaded photo keeps its own photo
    const room1 = testStore.createRoom({
      roomNumber: 'C-101',
      title: 'Room C-101',
      dormitelleId: dorm.id,
      propertyCategory: 'boarding_house',
      floor: 1,
      roomType: 'bedspace',
      capacity: 4,
      monthlyRate: 1800,
      rateBasis: 'per_head',
      securityDeposit: 1800,
      status: 'operational',
      address: dorm.address,
      latitude: dorm.latitude,
      longitude: dorm.longitude,
      photoUrl: '/uploads/rooms/room-101.png',
      description: 'Corner room.',
    });
    assert.equal(room1.photoUrl, '/uploads/rooms/room-101.png');

    // Room without explicit photo inherits Dormitelle cover photo
    const room2 = testStore.createRoom({
      roomNumber: 'C-102',
      title: 'Room C-102',
      dormitelleId: dorm.id,
      propertyCategory: 'boarding_house',
      floor: 1,
      roomType: 'bedspace',
      capacity: 4,
      monthlyRate: 1800,
      rateBasis: 'per_head',
      securityDeposit: 1800,
      status: 'operational',
      address: dorm.address,
      latitude: dorm.latitude,
      longitude: dorm.longitude,
      description: 'Second room.',
    });
    assert.equal(room2.photoUrl, '/uploads/rooms/dorm-cover.png');

    const ann = testStore.createAnnouncement({
      title: 'New Wing Open',
      body: 'Rooms are now open for viewing.',
      category: 'general',
      audience: 'public',
      isPinned: true,
      photoUrl: '/uploads/rooms/notice-banner.jpg',
    });
    assert.equal(ann.photoUrl, '/uploads/rooms/notice-banner.jpg');

    // Reload from disk and verify public listings return uploaded photos
    const reloaded = new DormitoryStore(file);
    assert.equal(reloaded.listDormitelles(false)[0]?.photoUrl, '/uploads/rooms/dorm-cover.png');
    assert.equal(
      reloaded.listRooms(false).find((r) => r.roomNumber === 'C-101')?.photoUrl,
      '/uploads/rooms/room-101.png'
    );
    assert.equal(reloaded.listAnnouncements(false)[0]?.photoUrl, '/uploads/rooms/notice-banner.jpg');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('upsertTenantFromVerifiedOAuth uses Supabase user ID, prevents duplicates, preserves existing info, and blocks admin email', () => {
  const { dir, file } = makeTempDbPath();
  try {
    const testStore = new DormitoryStore(file);
    const supabaseUid = '8f3e4e4a-9b1c-4a0d-9f4e-123456789abc';

    const profile = testStore.upsertTenantFromVerifiedOAuth({
      supabaseUserId: supabaseUid,
      email: 'alex.renter@gmail.com',
      fullName: 'Alex Renter',
      avatarUrl: 'https://example.com/avatar.png',
    });
    assert.equal(profile.id, supabaseUid);
    assert.equal(profile.supabaseUserId, supabaseUid);
    assert.equal(profile.role, 'user');
    assert.equal(profile.email, 'alex.renter@gmail.com');
    assert.equal(profile.avatarUrl, 'https://example.com/avatar.png');

    // Simulate user editing their display name locally
    profile.fullName = 'Alex Custom Name';

    // Signing in again with the same Google email or Supabase ID reuses the same profile & preserves info
    const again = testStore.upsertTenantFromVerifiedOAuth({
      supabaseUserId: supabaseUid,
      email: 'ALEX.RENTER@gmail.com',
      fullName: 'Alex Renter',
      avatarUrl: 'https://example.com/other-avatar.png',
    });
    assert.equal(again.id, profile.id);
    assert.equal(again.fullName, 'Alex Custom Name');
    assert.equal(again.avatarUrl, 'https://example.com/avatar.png');

    // Owner/admin email is rejected on renter OAuth
    assert.throws(
      () =>
        testStore.upsertTenantFromVerifiedOAuth({
          supabaseUserId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          email: getAuthorizedAdminEmail(),
          fullName: 'Owner Spoof',
        }),
      /Admin Login/i
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('formatSupabaseAuthError maps OAuth failures to clear user-friendly messages', () => {
  assert.match(formatSupabaseAuthError('access_denied'), /cancelled/i);
  assert.match(formatSupabaseAuthError('Provider is not enabled'), /not enabled in Supabase/i);
  assert.match(formatSupabaseAuthError('both auth code and code verifier'), /expired/i);
  assert.match(formatSupabaseAuthError('Failed to fetch'), /connect to the authentication server/i);
});

test('Dormitory vs Standalone unit rules block direct dormitory applications, sub-rooms on units, and full rooms', () => {
  const { dir, file } = makeTempDbPath();
  try {
    const testStore = new DormitoryStore(file);

    const dorm = testStore.createDormitelle({
      name: 'North Dormitory',
      address: 'Brgy. Central, City of Mati',
      listingType: 'dormitory',
      propertyCategory: 'boarding_house',
      latitude: 6.9551,
      longitude: 126.2166,
      photoUrl: '/uploads/rooms/north-dorm.png',
    });
    assert.equal(dorm.listingType, 'dormitory');

    const dormRoom = testStore.createRoom({
      roomNumber: 'ND-01',
      title: 'Room ND-01',
      dormitelleId: dorm.id,
      propertyCategory: 'boarding_house',
      floor: 1,
      roomType: 'single',
      capacity: 1,
      monthlyRate: 2000,
      rateBasis: 'per_room',
      securityDeposit: 2000,
      status: 'operational',
      address: dorm.address,
      latitude: dorm.latitude,
      longitude: dorm.longitude,
      description: 'Single room.',
    });

    const unit = testStore.createDormitelle({
      name: 'South Studio Unit',
      address: 'Brgy. Central, City of Mati',
      listingType: 'unit',
      propertyCategory: 'studio_type',
      rateBasis: 'per_room',
      defaultMonthlyRate: 6500,
      defaultCapacity: 1,
      defaultSecurityDeposit: 6500,
      latitude: 6.9551,
      longitude: 126.2166,
      photoUrl: '/uploads/rooms/south-unit.png',
    });
    assert.equal(unit.listingType, 'unit');
    assert.ok(unit.unitRoomId);

    // Cannot attach a sub-room to a standalone unit
    assert.throws(
      () =>
        testStore.createRoom({
          roomNumber: 'SU-99',
          title: 'Extra Room',
          dormitelleId: unit.id,
          propertyCategory: 'studio_type',
          floor: 1,
          roomType: 'single',
          capacity: 1,
          monthlyRate: 5000,
          rateBasis: 'per_room',
          securityDeposit: 5000,
          status: 'operational',
          address: unit.address,
          latitude: unit.latitude,
          longitude: unit.longitude,
          description: 'Invalid child room.',
        }),
      /only be added to a dormitory/i
    );

    const applicant = testStore.upsertTenantFromVerifiedOAuth({
      email: 'boarder1@gmail.com',
      fullName: 'Boarder One',
    });
    testStore.upsertTenantOnboarding(applicant.id, {
      fullName: 'Boarder One',
      phone: '09171234567',
      birthdate: '2000-01-15',
      address: 'Mati City, Davao Oriental',
      schoolOrWorkplace: 'DOrSU',
      emergencyContactName: 'Parent One',
      emergencyRelationship: 'Mother',
      emergencyContactPhone: '09181234567',
    });

    // Cannot apply directly to a dormitory without picking a room
    assert.throws(
      () => testStore.createApplication(applicant.id, null, { propertyId: dorm.id }),
      /cannot apply to a dormitory directly/i
    );

    // Applying to a room inside the dormitory succeeds
    const app = testStore.createApplication(applicant.id, dormRoom.id, { propertyId: dorm.id });
    assert.equal(app.roomId, dormRoom.id);
    assert.equal(app.propertyId, dorm.id);

    // Approve fills the 1-bed room; a second boarder cannot apply to the full room
    const adminProfile = (testStore as unknown as { state: { profiles: { id: string }[] } }).state.profiles[0];
    testStore.approveApplication(app.id, adminProfile.id, { moveInDate: '2026-12-01' });

    const secondApplicant = testStore.upsertTenantFromVerifiedOAuth({
      email: 'boarder2@gmail.com',
      fullName: 'Boarder Two',
    });
    testStore.upsertTenantOnboarding(secondApplicant.id, {
      fullName: 'Boarder Two',
      phone: '09172234567',
      birthdate: '2000-02-15',
      address: 'Mati City, Davao Oriental',
      schoolOrWorkplace: 'DOrSU',
      emergencyContactName: 'Parent Two',
      emergencyRelationship: 'Father',
      emergencyContactPhone: '09182234567',
    });
    assert.throws(
      () => testStore.createApplication(secondApplicant.id, dormRoom.id, { propertyId: dorm.id }),
      /full/i
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Monthly Rent blocks future billing periods, scopes by boarder, and Cash payments generate RCT receipts, notifications, and stay immutable', () => {
  const { dir, file } = makeTempDbPath();
  try {
    const testStore = new DormitoryStore(file);
    const adminId = (testStore as unknown as { state: { profiles: { id: string }[] } }).state.profiles[0].id;

    const unit = testStore.createDormitelle({
      name: 'Studio A',
      address: 'Brgy. Central, Mati',
      listingType: 'unit',
      propertyCategory: 'studio_type',
      rateBasis: 'per_room',
      defaultMonthlyRate: 3000,
      defaultCapacity: 2,
      defaultSecurityDeposit: 3000,
      latitude: 6.9551,
      longitude: 126.2166,
      photoUrl: '/uploads/rooms/studio-a.png',
    });

    const boarder1 = testStore.createTenantAsAdmin({
      firstName: 'Ana',
      lastName: 'Santos',
      roomId: unit.unitRoomId!,
      moveInDate: '2026-12-01',
      monthlyRent: 3000,
    });
    const boarder2 = testStore.createTenantAsAdmin({
      firstName: 'Ben',
      lastName: 'Reyes',
      roomId: unit.unitRoomId!,
      moveInDate: '2026-12-01',
      monthlyRent: 3000,
    });

    // Future month is rejected
    assert.throws(
      () => testStore.generateMonthlyRentBills('2099-01', { actorId: adminId }),
      /Future billing periods are locked/i
    );

    // Scoped generation bills only boarder1
    const currentPeriod = new Date().toISOString().slice(0, 7);
    const scopedRun = testStore.generateMonthlyRentBills(currentPeriod, {
      actorId: adminId,
      tenantId: boarder1.tenant.id,
    });
    assert.equal(scopedRun.createdCount, 1);
    assert.equal(scopedRun.scopeLabel, 'Ana Santos');
    assert.equal(scopedRun.createdDetails[0]?.tenantId, boarder1.tenant.id);

    // Cash payment auto-generates sequential RCT-YYYY-0001 receipt, ignores referenceNo, creates notification, and is immutable
    const cash1 = testStore.recordTenantCashPayment({
      tenantId: boarder1.tenant.id,
      amount: 3500,
      referenceNo: 'SHOULD-BE-IGNORED',
      recordedBy: adminId,
    });
    assert.match(cash1.receiptNumber, /^RCT-\d{4}-0001$/);
    assert.equal(cash1.payment.referenceNo, null);
    assert.equal(cash1.payment.receiptNumber, cash1.receiptNumber);
    assert.ok(cash1.creditAmount > 0);
    assert.equal(testStore.listTenantNotifications(boarder1.tenant.id).filter((n) => !n.isRead).length, 1);

    testStore.markAllTenantNotificationsRead(boarder1.tenant.id);
    assert.equal(testStore.listTenantNotifications(boarder1.tenant.id).filter((n) => !n.isRead).length, 0);

    const cash2 = testStore.recordTenantCashPayment({
      tenantId: boarder2.tenant.id,
      amount: 1000,
      recordedBy: adminId,
    });
    assert.match(cash2.receiptNumber, /^RCT-\d{4}-0002$/);

    // Recorded payments cannot be edited
    assert.throws(
      () => testStore.updatePaymentAsAdmin(cash1.payment.id, { amount: 9999 }),
      /cannot be edited/i
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DormitorySettings starts without sample heroPhotoUrl and persists/clears admin-uploaded heroPhotoUrl', () => {
  const { dir, file } = makeTempDbPath();
  try {
    const testStore = new DormitoryStore(file);
    assert.equal(testStore.getSettings().heroPhotoUrl, null);

    const updated = testStore.updateSettings({
      heroPhotoUrl: '/uploads/rooms/custom-hero.png',
    });
    assert.equal(updated.heroPhotoUrl, '/uploads/rooms/custom-hero.png');
    assert.equal(testStore.isRoomImageReferenced('/uploads/rooms/custom-hero.png'), true);

    const reloaded = new DormitoryStore(file);
    assert.equal(reloaded.getSettings().heroPhotoUrl, '/uploads/rooms/custom-hero.png');

    const cleared = reloaded.updateSettings({ heroPhotoUrl: '' });
    assert.equal(cleared.heroPhotoUrl, null);
    assert.equal(reloaded.isRoomImageReferenced('/uploads/rooms/custom-hero.png'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Admin pre-registration generates unique ARCIS-XXXX-XXXX code and claims boarder account cleanly', () => {
  const { dir, file } = makeTempDbPath();
  try {
    const testStore = new DormitoryStore(file);
    const unit = testStore.createDormitelle({
      name: 'Studio PreReg',
      address: 'Brgy. Central, Mati',
      listingType: 'unit',
      propertyCategory: 'studio_type',
      rateBasis: 'per_room',
      defaultMonthlyRate: 2500,
      defaultCapacity: 2,
      defaultSecurityDeposit: 2500,
      latitude: 6.9551,
      longitude: 126.2166,
      photoUrl: '/uploads/rooms/test-prereg-unit.jpg',
    });

    const boarder = testStore.createTenantAsAdmin({
      firstName: 'Carlo',
      lastName: 'Diaz',
      roomId: unit.unitRoomId!,
      moveInDate: '2026-12-01',
    });
    assert.equal(boarder.profile.isManualPendingClaim, true);
    const initialCode = boarder.profile.preRegCode;
    assert.ok(initialCode && /^ARCIS-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(initialCode));

    const regen = testStore.regenerateTenantPreRegCode(boarder.tenant.id);
    assert.ok(regen.profile.preRegCode && /^ARCIS-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(regen.profile.preRegCode));
    assert.notEqual(regen.profile.preRegCode, initialCode);

    // Invalid code rejected
    assert.throws(
      () =>
        testStore.registerTenantAccount({
          firstName: 'Carlo',
          lastName: 'Diaz',
          fullName: 'Carlo Diaz',
          email: 'carlo@gmail.com',
          phone: '09171234567',
          password: 'Password1!',
          acceptedAgreement: true,
          registrationType: 'pre_registered',
          preRegCode: 'ARCIS-0000-0000',
        }),
      /Invalid or already claimed/i
    );

    // Valid regenerated code claims profile and clears preRegCode
    const claimed = testStore.registerTenantAccount({
      firstName: 'Carlo',
      lastName: 'Diaz',
      fullName: 'Carlo Diaz',
      email: 'carlo@gmail.com',
      phone: '09171234567',
      password: 'Password1!',
      acceptedAgreement: true,
      registrationType: 'pre_registered',
      preRegCode: regen.profile.preRegCode!,
    });
    assert.equal(claimed.id, boarder.profile.id);
    assert.equal(claimed.isManualPendingClaim, false);
    assert.equal(claimed.preRegCode, null);

    // Reusing claimed code is rejected
    assert.throws(
      () =>
        testStore.registerTenantAccount({
          firstName: 'Other',
          lastName: 'User',
          fullName: 'Other User',
          email: 'other@gmail.com',
          phone: '09179999999',
          password: 'Password1!',
          acceptedAgreement: true,
          registrationType: 'pre_registered',
          preRegCode: regen.profile.preRegCode!,
        }),
      /Invalid or already claimed/i
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
