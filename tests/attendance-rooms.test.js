import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, TestClient } from './helper.js';

test('Attendance Green/Red alerts, Make-up clears absence without double count, ROOM_FULL & SCHEDULE_CONFLICT', async () => {
  const ctx = await startTestApp();
  try {
    const client = new TestClient(ctx.baseUrl);
    const login = await client.loginStaff('altafawok', 'admin', '123456');
    assert.equal(login.status, 200);

    // 1. Fetch sessions for altafawok
    const sessRes = await client.request('/api/t/altafawok/attendance/sessions');
    assert.equal(sessRes.status, 200);
    const latestSess = sessRes.data.sessions[0]; // Hessa 3

    // Scan STU-1001 (paid & 0 absences -> GREEN)
    const greenScan = await client.request('/api/t/altafawok/attendance/scan', {
      method: 'POST',
      body: { sessionId: latestSess.id, identifier: 'STU-1001' },
    });
    assert.equal(greenScan.status, 200);
    assert.equal(greenScan.data.alertLevel, 'green');

    // Scan STU-1003 (overdue + 2 absences -> RED)
    const redScan = await client.request('/api/t/altafawok/attendance/scan', {
      method: 'POST',
      body: { sessionId: latestSess.id, identifier: 'STU-1003' },
    });
    assert.equal(redScan.status, 200);
    assert.equal(redScan.data.alertLevel, 'red');
    assert.ok(redScan.data.priorAbsences >= 1);
    assert.ok(redScan.data.overdueBalance > 0);

    // 2. Make-up session clears STU-1002's prior absence without double-counting attendance
    const absencesBefore = await client.request('/api/t/altafawok/attendance/absences?studentIdentifier=STU-1002');
    assert.equal(absencesBefore.status, 200);
    assert.equal(absencesBefore.data.absences.length, 1);
    const missedSessionId = absencesBefore.data.absences[0].session_id;

    const makeupScan = await client.request('/api/t/altafawok/attendance/scan', {
      method: 'POST',
      body: {
        sessionId: latestSess.id,
        identifier: 'STU-1002',
        isMakeup: true,
        makeupForSessionId: missedSessionId,
      },
    });
    assert.equal(makeupScan.status, 200);
    assert.equal(makeupScan.data.compensatedCleared, true);

    const absencesAfter = await client.request('/api/t/altafawok/attendance/absences?studentIdentifier=STU-1002');
    assert.equal(absencesAfter.data.absences.length, 0);

    // Verify STU-1002 has exactly 1 attended credit (not 2)
    const stu2Row = ctx.db.prepare(`SELECT id FROM students WHERE student_code = 'STU-1002'`).get();
    const attCredits = ctx.db.prepare(`
      SELECT COUNT(*) AS cnt FROM attendance_records
      WHERE student_id = ? AND status IN ('present', 'late', 'makeup')
    `).get(stu2Row.id);
    assert.equal(Number(attCredits.cnt), 1);

    // 3. ROOM_FULL on student enrollment when enrolledCount >= min(room.capacity, group.max_capacity)
    const roomsOverview = await client.request('/api/t/altafawok/rooms/overview');
    const firstRoom = roomsOverview.data.rooms[0];
    const firstInst = roomsOverview.data.instructors[0];

    const smallRoomRes = await client.request('/api/t/altafawok/rooms', {
      method: 'POST',
      body: { branchId: firstRoom.branch_id, name: 'قاعة اختبار صغيرة', capacity: 2 },
    });
    assert.equal(smallRoomRes.status, 201);
    const smallRoomId = smallRoomRes.data.room.id;

    const smallGrpRes = await client.request('/api/t/altafawok/rooms/groups', {
      method: 'POST',
      body: {
        name: 'مجموعة تجريبية سعة 2',
        roomId: smallRoomId,
        instructorId: firstInst.id,
        grade: '2 ثانوي',
        maxCapacity: 10, // min(2, 10) = 2!
        monthlyFee: 250,
      },
    });
    assert.equal(smallGrpRes.status, 201);
    const smallGrpId = smallGrpRes.data.group.id;

    for (let i = 1; i <= 2; i++) {
      const sRes = await client.request('/api/t/altafawok/students', {
        method: 'POST',
        body: {
          fullName: `طالب سعة ${i}`,
          grade: '2 ثانوي',
          groupId: smallGrpId,
          phone: `0105555000${i}`,
          fatherPhone: `0106666000${i}`,
        },
      });
      assert.equal(sRes.status, 201);
    }

    // 3rd student MUST be blocked with 409 ROOM_FULL
    const overflowRes = await client.request('/api/t/altafawok/students', {
      method: 'POST',
      body: {
        fullName: 'طالب زيادة عن السعة',
        grade: '2 ثانوي',
        groupId: smallGrpId,
        phone: '01055550009',
        fatherPhone: '01066660009',
      },
    });
    assert.equal(overflowRes.status, 409);
    assert.equal(overflowRes.data.error.code, 'ROOM_FULL');

    // 4. Portal revision seat booking ROOM_FULL for student N+1
    const revEventId = ctx.db.prepare(`
      INSERT INTO revision_events (tenant_id, branch_id, room_id, title, grade, event_date, start_time, max_seats)
      VALUES (?, ?, ?, 'مراجعة سعة مقعد واحد', '3 ثانوي', date('now', '+2 days'), '12:00', 1)
    `).run(firstRoom.tenant_id, firstRoom.branch_id, smallRoomId).lastInsertRowid;

    const p1 = new TestClient(ctx.baseUrl);
    await p1.loginPortal('altafawok', 'STU-1001', '1234');
    const b1 = await p1.request(`/api/t/altafawok/portal/events/${revEventId}/book`, { method: 'POST', body: {} });
    assert.equal(b1.status, 201);

    const p2 = new TestClient(ctx.baseUrl);
    await p2.loginPortal('altafawok', 'STU-1004', '1234');
    const b2 = await p2.request(`/api/t/altafawok/portal/events/${revEventId}/book`, { method: 'POST', body: {} });
    assert.equal(b2.status, 409);
    assert.equal(b2.data.error.code, 'ROOM_FULL');

    // 5. SCHEDULE_CONFLICT on overlapping room, instructor, and branch+grade slots
    // Base slot: smallRoomId, firstInst.id, grade '2 ثانوي', fri 10:00-12:00
    const baseSlot = await client.request('/api/t/altafawok/rooms/slots', {
      method: 'POST',
      body: {
        groupId: smallGrpId,
        roomId: smallRoomId,
        instructorId: firstInst.id,
        dayOfWeek: 'fri',
        startTime: '10:00',
        endTime: '12:00',
      },
    });
    assert.equal(baseSlot.status, 201);

    const secondInst = roomsOverview.data.instructors.find((u) => u.id !== firstInst.id);

    // 5a. Room conflict (different instructor, different grade, SAME room)
    const roomConflict = await client.request('/api/t/altafawok/rooms/slots', {
      method: 'POST',
      body: {
        groupId: smallGrpId,
        roomId: smallRoomId,
        instructorId: secondInst.id,
        grade: '1 ثانوي',
        dayOfWeek: 'fri',
        startTime: '11:00',
        endTime: '13:00',
      },
    });
    assert.equal(roomConflict.status, 409);
    assert.equal(roomConflict.data.error.code, 'SCHEDULE_CONFLICT');

    // 5b. Instructor conflict (different room, different grade, SAME instructor)
    const instConflict = await client.request('/api/t/altafawok/rooms/slots', {
      method: 'POST',
      body: {
        groupId: smallGrpId,
        roomId: firstRoom.id,
        instructorId: firstInst.id,
        grade: '1 ثانوي',
        dayOfWeek: 'fri',
        startTime: '11:30',
        endTime: '13:30',
      },
    });
    assert.equal(instConflict.status, 409);
    assert.equal(instConflict.data.error.code, 'SCHEDULE_CONFLICT');

    // 5c. Branch + grade conflict (different room, different instructor, SAME branch & grade '2 ثانوي')
    const gradeConflict = await client.request('/api/t/altafawok/rooms/slots', {
      method: 'POST',
      body: {
        groupId: smallGrpId,
        roomId: firstRoom.id,
        instructorId: secondInst.id,
        grade: '2 ثانوي',
        dayOfWeek: 'fri',
        startTime: '10:30',
        endTime: '11:30',
      },
    });
    assert.equal(gradeConflict.status, 409);
    assert.equal(gradeConflict.data.error.code, 'SCHEDULE_CONFLICT');
  } finally {
    await ctx.cleanup();
  }
});
