export function getChurnAndWeeklyBrief(db, tenantId, branchId = null) {
  const branchClause = branchId ? 'AND s.branch_id = ?' : '';
  const params = branchId ? [tenantId, branchId] : [tenantId];

  const students = db.prepare(`
    SELECT s.id, s.student_code, s.full_name, s.grade, s.phone, s.father_phone, s.branch_id, g.name AS group_name
    FROM students s
    LEFT JOIN groups g ON g.id = s.group_id
    WHERE s.tenant_id = ? AND s.status = 'active' ${branchClause}
  `).all(...params);

  const absStmt = db.prepare(`
    SELECT COUNT(*) AS cnt FROM attendance_records
    WHERE tenant_id = ? AND student_id = ? AND status = 'absent'
  `);
  const overdueStmt = db.prepare(`
    SELECT COALESCE(SUM(amount - paid_amount), 0) AS bal
    FROM invoices
    WHERE tenant_id = ? AND student_id = ? AND status IN ('unpaid', 'partial') AND date(due_date) <= date('now')
  `);
  const examStmt = db.prepare(`
    SELECT AVG(percentage) AS avg_pct, COUNT(*) AS cnt
    FROM exam_results
    WHERE tenant_id = ? AND student_id = ?
  `);

  const riskList = [];
  for (const stu of students) {
    const absences = Number(absStmt.get(tenantId, stu.id)?.cnt || 0);
    const overdue = Number(overdueStmt.get(tenantId, stu.id)?.bal || 0);
    const examRow = examStmt.get(tenantId, stu.id);
    const examCount = Number(examRow?.cnt || 0);
    const avgExam = examCount > 0 ? Number(examRow.avg_pct) : null;

    let score = 0;
    const reasons = [];
    if (absences > 0) {
      score += Math.min(50, absences * 25);
      reasons.push(`غياب ${absences} حصص`);
    }
    if (overdue > 0) {
      score += 30;
      reasons.push(`متأخرات ${overdue.toFixed(0)} ج.م`);
    }
    if (avgExam !== null && avgExam < 60) {
      score += avgExam < 40 ? 35 : 20;
      reasons.push(`متوسط درجات منخفض (${avgExam.toFixed(0)}%)`);
    }

    const riskScore = Math.min(100, score);
    if (riskScore > 0) {
      let recommendation = 'متابعة روتينية عبر جروب المجموعة';
      if (riskScore >= 70) {
        recommendation = 'اتصال فوري بولي الأمر + فتح تذكرة متابعة + حصة تعويض';
      } else if (riskScore >= 40) {
        recommendation = 'رسالة واتساب تذكير لولي الأمر ومتابعة الواجب';
      }
      riskList.push({
        studentId: stu.id,
        studentCode: stu.student_code,
        fullName: stu.full_name,
        grade: stu.grade,
        groupName: stu.group_name || '—',
        fatherPhone: stu.father_phone,
        riskScore,
        riskLevel: riskScore >= 70 ? 'high' : riskScore >= 40 ? 'medium' : 'low',
        reasons,
        reasonText: reasons.join(' • '),
        recommendation,
        absences,
        overdueBalance: overdue,
        avgExamPercentage: avgExam !== null ? Math.round(avgExam * 10) / 10 : null,
      });
    }
  }

  riskList.sort((a, b) => b.riskScore - a.riskScore);

  const sessionStats = db.prepare(`
    SELECT
      ats.id AS session_id,
      ats.title,
      ats.topic,
      ats.session_date,
      g.name AS group_name,
      SUM(CASE WHEN ar.status = 'absent' THEN 1 ELSE 0 END) AS absent_count,
      COUNT(ar.id) AS total_records
    FROM attendance_sessions ats
    LEFT JOIN groups g ON g.id = ats.group_id
    LEFT JOIN attendance_records ar ON ar.session_id = ats.id AND ar.tenant_id = ats.tenant_id
    WHERE ats.tenant_id = ?
    GROUP BY ats.id
    HAVING absent_count > 0
    ORDER BY absent_count DESC, ats.session_date DESC
    LIMIT 6
  `).all(tenantId);

  const totalCollectedRow = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE tenant_id = ?
  `).get(tenantId);

  const highRiskCount = riskList.filter((r) => r.riskScore >= 60).length;
  const topMissedTopic = sessionStats[0]?.topic || sessionStats[0]?.title || 'لا توجد دروس متعثرة حالياً';

  const weeklyBrief = {
    generatedAt: new Date().toISOString(),
    activeStudentsCount: students.length,
    atRiskCount: riskList.length,
    highRiskCount,
    totalCollected: Number(totalCollectedRow?.total || 0),
    topMissedTopic,
    headline: highRiskCount > 0
      ? `تنبيه: يوجد ${highRiskCount} طالب في دائرة خطر الانقطاع وتحتاج متابعة فورية`
      : 'مؤشرات الانتظام مستقرة — لا توجد حالات خطر حرجة حالياً',
    actionItems: [
      highRiskCount > 0
        ? `التواصل مع أولياء أمور ${highRiskCount} طالب لديهم غياب متكرر أو متأخرات.`
        : 'الاستمرار في إرسال ملخصات الحضور الأسبوعية لأولياء الأمور.',
      sessionStats.length > 0
        ? `إتاحة فيديو تعويض ومراجعة سريعة لدرس "${topMissedTopic}" بسبب ارتفاع الغياب.`
        : 'نسبة حضور الحصص الأخيرة ممتازة ولا تتطلب إعادة شرح إضافية.',
    ],
  };

  return {
    churnRisks: riskList,
    missedLessons: sessionStats,
    weeklyBrief,
  };
}
