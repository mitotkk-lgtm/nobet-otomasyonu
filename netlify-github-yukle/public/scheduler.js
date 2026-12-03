/**
 * Pansiyon Belletmen Nöbet Dağıtım Motoru (Fair Scheduler Engine)
 * MEB Standartlarına ve Kullanıcı Kriterlerine Uygun Adil Dağıtım Algoritması
 * Kız Pansiyonu (0-3 sütun) + Erkek Pansiyonu (0-3 sütun) = En fazla 6 nöbetçi belletici sütunu
 */

class DutyScheduler {
  constructor() {
    this.turkishDays = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
    this.monthNames = [
      'Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran',
      'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'
    ];
    this.MAX_PER_GENDER = 3; // Kız için en fazla 3, Erkek için en fazla 3
    this.MAX_DUTY_COLUMNS = 6; // Toplam en fazla 6 belletici sütunu
    this.MIN_DUTY_COLUMNS = 1;
    this.FEMALE_SLOT_IDS = ['kiz1', 'kiz2', 'kiz3'];
    this.MALE_SLOT_IDS = ['erkek1', 'erkek2', 'erkek3'];
    this.ALL_SLOT_IDS = ['kiz1', 'kiz2', 'kiz3', 'erkek1', 'erkek2', 'erkek3'];
  }

  // Varsayılan Nöbetçi Belletici Sütunları (1 Kız + 2 Erkek = 3 sütun; Kız maks. 3, Erkek maks. 3 -> Toplam maks. 6)
  getDefaultDutyColumns() {
    return [
      { id: 'kiz1', title: 'KIZ PANSİYONU', gender: 'K' },
      { id: 'erkek1', title: 'ERKEK PANSİYONU (1)', gender: 'E' },
      { id: 'erkek2', title: 'ERKEK PANSİYONU (2)', gender: 'E' }
    ];
  }

  // Kız (0..3) ve Erkek (0..3) sayılarına göre sütun listesi oluştur
  buildDutyColumns(femaleCount, maleCount, existingCols = []) {
    let fCount = Math.min(this.MAX_PER_GENDER, Math.max(0, parseInt(femaleCount, 10) || 0));
    let mCount = Math.min(this.MAX_PER_GENDER, Math.max(0, parseInt(maleCount, 10) || 0));

    if (fCount === 0 && mCount === 0) {
      fCount = 1;
    }

    const existingMap = {};
    if (Array.isArray(existingCols)) {
      existingCols.forEach(c => {
        if (c && c.id) existingMap[c.id] = c;
      });
    }

    const result = [];
    for (let i = 0; i < fCount; i++) {
      const id = this.FEMALE_SLOT_IDS[i];
      const prev = existingMap[id];
      const defaultTitle = fCount === 1 ? 'KIZ PANSİYONU' : `KIZ PANSİYONU (${i + 1})`;
      result.push({
        id,
        gender: 'K',
        title: (prev && typeof prev.title === 'string' && prev.title.trim()) ? prev.title.trim() : defaultTitle
      });
    }

    for (let i = 0; i < mCount; i++) {
      const id = this.MALE_SLOT_IDS[i];
      const prev = existingMap[id];
      const defaultTitle = mCount === 1 ? 'ERKEK PANSİYONU' : `ERKEK PANSİYONU (${i + 1})`;
      result.push({
        id,
        gender: 'E',
        title: (prev && typeof prev.title === 'string' && prev.title.trim()) ? prev.title.trim() : defaultTitle
      });
    }

    return result;
  }

  // Sütun listesini Kız (0..3) + Erkek (0..3) = toplam 1..6 sütun olarak normalize et
  normalizeDutyColumns(columns) {
    if (!Array.isArray(columns) || columns.length === 0) {
      return this.getDefaultDutyColumns();
    }

    const femaleCols = [];
    const maleCols = [];

    columns.forEach(col => {
      if (!col || typeof col !== 'object') return;
      if (col.gender === 'K' && femaleCols.length < this.MAX_PER_GENDER) {
        femaleCols.push(col);
      } else if (col.gender === 'E' && maleCols.length < this.MAX_PER_GENDER) {
        maleCols.push(col);
      } else if (col.gender !== 'K' && col.gender !== 'E') {
        // Eski 'A' veya tanımsız cinsiyetleri uygun tarafa al
        if (maleCols.length < this.MAX_PER_GENDER) {
          maleCols.push({ ...col, gender: 'E' });
        } else if (femaleCols.length < this.MAX_PER_GENDER) {
          femaleCols.push({ ...col, gender: 'K' });
        }
      }
    });

    if (femaleCols.length === 0 && maleCols.length === 0) {
      return this.getDefaultDutyColumns();
    }

    const normalized = [];
    femaleCols.forEach((col, idx) => {
      const defaultTitle = femaleCols.length === 1 ? 'KIZ PANSİYONU' : `KIZ PANSİYONU (${idx + 1})`;
      normalized.push({
        id: this.FEMALE_SLOT_IDS[idx],
        gender: 'K',
        title: (typeof col.title === 'string' && col.title.trim()) ? col.title.trim() : defaultTitle
      });
    });

    maleCols.forEach((col, idx) => {
      const defaultTitle = maleCols.length === 1 ? 'ERKEK PANSİYONU' : `ERKEK PANSİYONU (${idx + 1})`;
      normalized.push({
        id: this.MALE_SLOT_IDS[idx],
        gender: 'E',
        title: (typeof col.title === 'string' && col.title.trim()) ? col.title.trim() : defaultTitle
      });
    });

    return normalized;
  }

  // Eski kayıt formatlarından (kiz/erkek1/erkek2 veya col1/col2/col3) yeni 6 sütunlu formata (kiz1..3, erkek1..3) geçiş
  migrateDayObject(day, legacyColumns = null) {
    if (!day || typeof day !== 'object') return day;
    const migrated = { ...day };
    const oldLocked = (day.locked && typeof day.locked === 'object') ? day.locked : {};

    // 1. Orijinal şablon formatı: kiz, erkek1, erkek2
    if (migrated.kiz1 === undefined && day.kiz !== undefined) migrated.kiz1 = day.kiz;
    if (migrated.erkek1 === undefined && day.erkek1 !== undefined) migrated.erkek1 = day.erkek1;
    if (migrated.erkek2 === undefined && day.erkek2 !== undefined) migrated.erkek2 = day.erkek2;

    // 2. Ara format: col1, col2, col3
    const hasLegacyColKeys = day.col1 !== undefined || day.col2 !== undefined || day.col3 !== undefined;
    const hasNewKeys = day.kiz1 !== undefined || day.kiz2 !== undefined || day.kiz3 !== undefined ||
                       day.erkek1 !== undefined || day.erkek2 !== undefined || day.erkek3 !== undefined;

    if (hasLegacyColKeys && !hasNewKeys) {
      const refCols = Array.isArray(legacyColumns) && legacyColumns.length > 0
        ? legacyColumns
        : [
            { id: 'col1', gender: 'K' },
            { id: 'col2', gender: 'E' },
            { id: 'col3', gender: 'E' }
          ];
      let fIdx = 0;
      let mIdx = 0;
      refCols.forEach(c => {
        if (!c || !c.id) return;
        const val = day[c.id];
        const lck = !!oldLocked[c.id];
        if (c.gender === 'K' && fIdx < this.MAX_PER_GENDER) {
          const targetId = this.FEMALE_SLOT_IDS[fIdx++];
          migrated[targetId] = val !== undefined ? val : null;
          oldLocked[targetId] = lck;
        } else if (mIdx < this.MAX_PER_GENDER) {
          const targetId = this.MALE_SLOT_IDS[mIdx++];
          migrated[targetId] = val !== undefined ? val : null;
          oldLocked[targetId] = lck;
        }
      });
    }

    // Tüm 6 slot + etüt alanlarını garanti altına al
    this.ALL_SLOT_IDS.forEach(slotId => {
      if (migrated[slotId] === undefined) migrated[slotId] = null;
    });
    if (migrated.etut === undefined) migrated.etut = null;

    migrated.locked = {
      kiz1: oldLocked.kiz1 !== undefined ? !!oldLocked.kiz1 : !!oldLocked.kiz,
      kiz2: !!oldLocked.kiz2,
      kiz3: !!oldLocked.kiz3,
      erkek1: !!oldLocked.erkek1,
      erkek2: !!oldLocked.erkek2,
      erkek3: !!oldLocked.erkek3,
      etut: !!oldLocked.etut
    };

    return migrated;
  }

  // Ayın gün sayısını hesapla
  getDaysInMonth(year, monthIndex) {
    return new Date(year, monthIndex + 1, 0).getDate();
  }

  // Tarih formatla (YYYY-MM-DD)
  formatDateKey(year, monthIndex, day) {
    const m = String(monthIndex + 1).padStart(2, '0');
    const d = String(day).padStart(2, '0');
    return `${year}-${m}-${d}`;
  }

  // Ay takvimi oluştur
  generateMonthDays(year, monthIndex, closedDatesMap = {}) {
    const totalDays = this.getDaysInMonth(year, monthIndex);
    const days = [];

    for (let d = 1; d <= totalDays; d++) {
      const dateObj = new Date(year, monthIndex, d);
      const dayOfWeek = dateObj.getDay(); // 0: Paz, 1: Pzt, ..., 6: Cmt
      const dateKey = this.formatDateKey(year, monthIndex, d);
      const isWeekend = dayOfWeek === 0 || dayOfWeek === 6; // Sadece Cumartesi (6) ve Pazar (0)

      // Etüt kuralı: Cuma (5) ve Cumartesi (6) etüt olmaz, diğer günlerde (Paz, Pzt, Sal, Çar, Per) etüt olur
      const hasEtut = dayOfWeek !== 5 && dayOfWeek !== 6;

      const isClosed = !!closedDatesMap[dateKey];
      const closedReason = closedDatesMap[dateKey] || '';

      days.push({
        dayNumber: d,
        dateKey: dateKey,
        dayOfWeek: dayOfWeek,
        dayName: this.turkishDays[dayOfWeek],
        isWeekend: isWeekend,
        hasEtut: hasEtut,
        isClosed: isClosed,
        closedReason: closedReason,
        kiz1: null,
        kiz2: null,
        kiz3: null,
        erkek1: null,
        erkek2: null,
        erkek3: null,
        etut: null,
        locked: {
          kiz1: false,
          kiz2: false,
          kiz3: false,
          erkek1: false,
          erkek2: false,
          erkek3: false,
          etut: false
        }
      });
    }

    return days;
  }

  // Öğretmenin belirli bir günde nöbet tutabilme uygunluğunu kontrol et
  canTeacherWork(teacher, day, currentAssignments = {}, activeColIds = null) {
    if (!teacher || !teacher.active) return false;
    if (teacher.exempt) return false;

    // 1. Öğretmenin kapalı/mazeretli günleri
    if (teacher.blockedDates && teacher.blockedDates.includes(day.dateKey)) {
      return false;
    }

    // 2. Haftanın kapalı günleri
    if (teacher.blockedDays && teacher.blockedDays.includes(day.dayOfWeek)) {
      return false;
    }

    // 3. Aynı gün başka bir aktif göreve atanmış mı?
    const colsToCheck = Array.isArray(activeColIds) ? activeColIds : this.ALL_SLOT_IDS;
    for (let i = 0; i < colsToCheck.length; i++) {
      if (currentAssignments[colsToCheck[i]] === teacher.name) return false;
    }
    if (currentAssignments.etut === teacher.name) return false;

    return true;
  }

  /**
   * ADİL DAĞITIM ALGORİTMASI (Kız 0..3 + Erkek 0..3 = Toplam 1..6 Sütun, Kilitli Nöbetleri Koruma ve Etüt Kuralı)
   * @param {Array} days - Günler listesi
   * @param {Array} teachers - Öğretmen listesi
   * @param {Object} options - Tercihler (balanceWeekends, avoidConsecutive, enableEtut, dutyColumns)
   */
  distributeDuties(days, teachers, options = {}) {
    const {
      balanceWeekends = true,
      avoidConsecutive = true,
      enableEtut = false,
      dutyColumns = null
    } = options;

    const activeColumns = this.normalizeDutyColumns(dutyColumns);
    const activeColIds = activeColumns.map(c => c.id);

    const femaleTeachers = teachers.filter(t => t.gender === 'K' && t.active && !t.exempt);
    const maleTeachers = teachers.filter(t => t.gender === 'E' && t.active && !t.exempt);
    const allActiveTeachers = [...femaleTeachers, ...maleTeachers];
    const etutTeachers = allActiveTeachers.filter(t => t.etutEligible);

    const getPoolForColumn = (col) => (col.gender === 'K' ? femaleTeachers : maleTeachers);

    // Takip sayaçları (her öğretmenin atandığı tüm günleri çift yönlü ardışık kontrol için tut)
    const stats = {};
    teachers.forEach(t => {
      stats[t.name] = {
        total: 0,
        weekend: 0,
        weekday: 0,
        etut: 0,
        dayCounts: {}
      };
    });

    const addAssignedDay = (tName, dayNumber) => {
      if (!stats[tName]) return;
      stats[tName].dayCounts[dayNumber] = (stats[tName].dayCounts[dayNumber] || 0) + 1;
    };

    const removeAssignedDay = (tName, dayNumber) => {
      if (!stats[tName]) return;
      const cur = stats[tName].dayCounts[dayNumber] || 0;
      if (cur <= 1) delete stats[tName].dayCounts[dayNumber];
      else stats[tName].dayCounts[dayNumber] = cur - 1;
    };

    const hasAdjacentDuty = (tName, dayNumber) => {
      const dc = stats[tName] && stats[tName].dayCounts;
      if (!dc) return false;
      return (dc[dayNumber - 1] || 0) > 0 || (dc[dayNumber + 1] || 0) > 0;
    };

    const hasGap2Duty = (tName, dayNumber) => {
      const dc = stats[tName] && stats[tName].dayCounts;
      if (!dc) return false;
      return (dc[dayNumber - 2] || 0) > 0 || (dc[dayNumber + 2] || 0) > 0;
    };

    const hasNearbyWeekendDuty = (tName, dayNumber) => {
      const dc = stats[tName] && stats[tName].dayCounts;
      if (!dc) return false;
      for (const key in dc) {
        if ((dc[key] || 0) <= 0) continue;
        const diff = Math.abs(parseInt(key, 10) - dayNumber);
        if (diff >= 5 && diff <= 9) return true;
      }
      return false;
    };

    // Sonuç gün kopyaları - Kilitli (sabitlenmiş) nöbetleri koru, pasif sütunları temizle
    const resultDays = days.map(rawDay => {
      const d = this.migrateDayObject(rawDay);
      const locked = d.locked || {};
      const nextDay = {
        ...d,
        locked: {
          kiz1: false, kiz2: false, kiz3: false,
          erkek1: false, erkek2: false, erkek3: false,
          etut: !!locked.etut
        },
        kiz1: null, kiz2: null, kiz3: null,
        erkek1: null, erkek2: null, erkek3: null,
        etut: locked.etut ? d.etut : (enableEtut ? null : d.etut)
      };

      activeColIds.forEach(colId => {
        nextDay.locked[colId] = !!locked[colId];
        nextDay[colId] = locked[colId] ? d[colId] : null;
      });

      return nextDay;
    });

    // 0. ADIM: Kilitli olan önceden yerleştirilmiş nöbetleri sayaçlara işle
    for (let i = 0; i < resultDays.length; i++) {
      const day = resultDays[i];
      if (day.isClosed) continue;
      const locked = day.locked || {};

      [...activeColIds, 'etut'].forEach(role => {
        if (locked[role] && day[role]) {
          const tName = day[role];
          if (stats[tName]) {
            if (role === 'etut') {
              stats[tName].etut++;
            } else {
              stats[tName].total++;
              if (day.isWeekend) stats[tName].weekend++;
              else stats[tName].weekday++;
            }
            addAssignedDay(tName, day.dayNumber);
          }
        }
      });
    }

    // Açık hafta sonu günlerini bul (Adil hafta sonu dağıtımında mazeret/kıtlık hesabı için)
    const openWeekendDays = resultDays.filter(d => !d.isClosed && d.isWeekend);

    const countRemainingAvailWeekends = (teacher, afterDayNumber) => {
      let count = 0;
      for (let i = 0; i < openWeekendDays.length; i++) {
        const wd = openWeekendDays[i];
        if (wd.dayNumber === afterDayNumber) continue;
        if (teacher.blockedDates && teacher.blockedDates.includes(wd.dateKey)) continue;
        if (teacher.blockedDays && teacher.blockedDays.includes(wd.dayOfWeek)) continue;
        if ((stats[teacher.name] && stats[teacher.name].dayCounts[wd.dayNumber] || 0) > 0) continue;
        count++;
      }
      return count;
    };

    // Yardımcı: Adaylar arasından en uygun ve en adil öğretmeni seç
    const pickBestCandidate = (candidates, day, isWeekendDuty = false, isEtutDuty = false) => {
      const eligible = candidates.filter(t => this.canTeacherWork(t, day, day, activeColIds));
      if (eligible.length === 0) return null;

      eligible.sort((a, b) => {
        const sA = stats[a.name];
        const sB = stats[b.name];

        let scoreA = 0;
        let scoreB = 0;

        if (isEtutDuty) {
          scoreA = sA.etut * 100 + sA.total * 20;
          scoreB = sB.etut * 100 + sB.total * 20;
        } else if (balanceWeekends && isWeekendDuty) {
          // HAFTA SONU ÖNCELİK KURALI:
          // 0 hafta sonu olan öğretmen her zaman 1 hafta sonu olandan önce gelir (herkese en az 1 hafta sonu!)
          scoreA = sA.weekend * 1000 + sA.total * 10;
          scoreB = sB.weekend * 1000 + sB.total * 10;

          // Henüz hiç hafta sonu almamış öğretmenler arasında, müsait hafta sonu daha az olanı öne al (açıkta kalmasın)
          if (sA.weekend === 0) scoreA += countRemainingAvailWeekends(a, day.dayNumber) * 30;
          if (sB.weekend === 0) scoreB += countRemainingAvailWeekends(b, day.dayNumber) * 30;

          // 2. hafta sonunu alanlar için ardışık haftalara denk gelmemesini tercih et
          if (sA.weekend > 0 && hasNearbyWeekendDuty(a.name, day.dayNumber)) scoreA += 40;
          if (sB.weekend > 0 && hasNearbyWeekendDuty(b.name, day.dayNumber)) scoreB += 40;
        } else {
          // HAFTA İÇİ DENGESİ: Toplam nöbet sayısını eşitle (hafta sonu alanlar hafta içi daha az alır -> toplam adil kalır)
          scoreA = sA.total * 200 + sA.weekday * 15 + sA.weekend * 8 + sA.etut * 5;
          scoreB = sB.total * 200 + sB.weekday * 15 + sB.weekend * 8 + sB.etut * 5;
        }

        if (avoidConsecutive) {
          if (hasAdjacentDuty(a.name, day.dayNumber)) scoreA += 5000;
          if (hasAdjacentDuty(b.name, day.dayNumber)) scoreB += 5000;

          if (!isWeekendDuty) {
            if (hasGap2Duty(a.name, day.dayNumber)) scoreA += 25;
            if (hasGap2Duty(b.name, day.dayNumber)) scoreB += 25;
          }
        }

        scoreA += Math.random() * 0.5;
        scoreB += Math.random() * 0.5;

        return scoreA - scoreB;
      });

      return eligible[0];
    };

    const assignDutyToDay = (day, colId, teacher) => {
      day[colId] = teacher.name;
      stats[teacher.name].total++;
      if (day.isWeekend) stats[teacher.name].weekend++;
      else stats[teacher.name].weekday++;
      addAssignedDay(teacher.name, day.dayNumber);
    };

    const canPlaceOnWeekendSlot = (teacher, day, colId) => {
      const withoutSlot = { ...day, [colId]: null };
      if (!this.canTeacherWork(teacher, day, withoutSlot, activeColIds)) return false;
      if (avoidConsecutive && hasAdjacentDuty(teacher.name, day.dayNumber)) return false;
      return true;
    };

    const replaceWeekendSlot = (day, colId, oldName, newTeacher) => {
      if (oldName && stats[oldName]) {
        stats[oldName].total = Math.max(0, stats[oldName].total - 1);
        stats[oldName].weekend = Math.max(0, stats[oldName].weekend - 1);
        removeAssignedDay(oldName, day.dayNumber);
      }
      assignDutyToDay(day, colId, newTeacher);
    };

    // 1. ADIM: HAFTA SONU NÖBETLERİNİ ÖNCELİKLİ VE ADİL DAĞIT (Her öğretmene en az 1 hafta sonu hedefi)
    if (balanceWeekends) {
      // Kısıtı en fazla (uygun adayı en az) hafta sonu günlerini önce doldur
      const sortedWeekendDays = [...openWeekendDays].sort((a, b) => {
        const eligA = allActiveTeachers.filter(t => this.canTeacherWork(t, a, a, activeColIds)).length;
        const eligB = allActiveTeachers.filter(t => this.canTeacherWork(t, b, b, activeColIds)).length;
        if (eligA !== eligB) return eligA - eligB;
        return a.dayNumber - b.dayNumber;
      });

      for (let i = 0; i < sortedWeekendDays.length; i++) {
        const day = sortedWeekendDays[i];
        const locked = day.locked || {};
        for (let cIdx = 0; cIdx < activeColumns.length; cIdx++) {
          const col = activeColumns[cIdx];
          const colId = col.id;
          if (!locked[colId] || !day[colId]) {
            const pool = getPoolForColumn(col);
            const bestTeacher = pickBestCandidate(pool, day, true, false);
            if (bestTeacher) {
              assignDutyToDay(day, colId, bestTeacher);
            }
          }
        }
      }

      // 1B. ADIM: HAFTA SONU ADALET DÜZELTME (Takas / Zincirleme Dengeleme)
      // 0 hafta sonu kalan (veya en az alan) öğretmenler için 2+ hafta sonu olanlardan güvenli aktarım yap
      const polishWeekendFairness = (genderCode, pool) => {
        const genderColIds = activeColumns.filter(c => c.gender === genderCode).map(c => c.id);
        if (genderColIds.length === 0 || pool.length < 2) return;

        const teacherByName = {};
        pool.forEach(t => { teacherByName[t.name] = t; });

        for (let pass = 0; pass < 24; pass++) {
          let improved = false;

          // En az hafta sonu nöbeti olan öğretmenleri (özellikle 0 olanları) sırayla kontrol et
          const sortedLow = [...pool].sort((a, b) => stats[a.name].weekend - stats[b.name].weekend);

          for (let li = 0; li < sortedLow.length && !improved; li++) {
            const tLow = sortedLow[li];
            const lowW = stats[tLow.name].weekend;

            // Kilitli olmayan ve kendisinden en az 2 fazla hafta sonu tutan (lowW + 2 <= highW) slotları ara
            const highSlots = [];
            for (let wi = 0; wi < openWeekendDays.length; wi++) {
              const wd = openWeekendDays[wi];
              const locked = wd.locked || {};
              for (let ci = 0; ci < genderColIds.length; ci++) {
                const cid = genderColIds[ci];
                if (locked[cid] || !wd[cid]) continue;
                const holderName = wd[cid];
                if (stats[holderName] && stats[holderName].weekend >= lowW + 2) {
                  highSlots.push({ day: wd, colId: cid, holderName });
                }
              }
            }

            if (highSlots.length === 0) continue;

            // 1) Doğrudan aktarım: tLow doğrudan tHigh'ın hafta sonu slotuna geçebiliyor mu?
            for (let hi = 0; hi < highSlots.length && !improved; hi++) {
              const hs = highSlots[hi];
              if (canPlaceOnWeekendSlot(tLow, hs.day, hs.colId)) {
                replaceWeekendSlot(hs.day, hs.colId, hs.holderName, tLow);
                improved = true;
              }
            }

            // 2) 1 ara adımlı zincir aktarım: tLow -> tMid'in günü, tMid -> tHigh'ın günü
            if (!improved) {
              for (let wi = 0; wi < openWeekendDays.length && !improved; wi++) {
                const midDay = openWeekendDays[wi];
                const midLocked = midDay.locked || {};
                for (let ci = 0; ci < genderColIds.length && !improved; ci++) {
                  const midCol = genderColIds[ci];
                  if (midLocked[midCol] || !midDay[midCol]) continue;
                  const midName = midDay[midCol];
                  if (midName === tLow.name) continue;
                  const tMid = teacherByName[midName];
                  if (!tMid) continue;
                  if (!canPlaceOnWeekendSlot(tLow, midDay, midCol)) continue;

                  // tMid, highSlots'taki bir güne (midDay hariç) geçebiliyor mu?
                  for (let hi = 0; hi < highSlots.length && !improved; hi++) {
                    const hs = highSlots[hi];
                    if (hs.day.dayNumber === midDay.dayNumber) continue;
                    if (hs.holderName === midName) continue;

                    // tMid'in midDay'den geçici ayrıldığını varsayarak hs.day uygunluğunu kontrol et
                    removeAssignedDay(midName, midDay.dayNumber);
                    const midCanTakeHigh = canPlaceOnWeekendSlot(tMid, hs.day, hs.colId);
                    addAssignedDay(midName, midDay.dayNumber);

                    if (midCanTakeHigh) {
                      replaceWeekendSlot(midDay, midCol, midName, tLow);
                      replaceWeekendSlot(hs.day, hs.colId, hs.holderName, tMid);
                      improved = true;
                    }
                  }
                }
              }
            }
          }

          if (!improved) break;
        }
      };

      polishWeekendFairness('K', femaleTeachers);
      polishWeekendFairness('E', maleTeachers);
    }

    // 2. ADIM: HAFTA İÇİ (veya balanceWeekends kapalıysa tüm günlerin) NÖBETLERİNİ DOLDUR
    for (let i = 0; i < resultDays.length; i++) {
      const day = resultDays[i];
      if (day.isClosed) continue;
      if (balanceWeekends && day.isWeekend) continue;
      const locked = day.locked || {};

      for (let cIdx = 0; cIdx < activeColumns.length; cIdx++) {
        const col = activeColumns[cIdx];
        const colId = col.id;
        if (!locked[colId] || !day[colId]) {
          const pool = getPoolForColumn(col);
          const bestTeacher = pickBestCandidate(pool, day, day.isWeekend, false);
          if (bestTeacher) {
            assignDutyToDay(day, colId, bestTeacher);
          }
        }
      }
    }

    // 3. ADIM: ETÜT NÖBETİ (İsteğe bağlı - Kadın ve Erkek tüm uygun öğretmenler arasında adil dağıtım)
    if (enableEtut) {
      for (let i = 0; i < resultDays.length; i++) {
        const day = resultDays[i];
        if (day.isClosed || !day.hasEtut) continue;
        const locked = day.locked || {};
        if (!locked.etut || !day.etut) {
          const etutPool = etutTeachers.length > 0 ? etutTeachers : allActiveTeachers;
          const bestEtut = pickBestCandidate(etutPool, day, false, true);
          if (bestEtut) {
            day.etut = bestEtut.name;
            stats[bestEtut.name].etut++;
            addAssignedDay(bestEtut.name, day.dayNumber);
          }
        }
      }
    }

    return {
      days: resultDays,
      stats: this.calculateRosterStats(resultDays, teachers, activeColumns)
    };
  }

  // Çizelgeden istatistikleri hesapla (Sadece aktif sütunlar + etüt)
  calculateRosterStats(days, teachers, dutyColumns = null) {
    const activeColumns = this.normalizeDutyColumns(dutyColumns);
    const activeColIds = activeColumns.map(c => c.id);
    const stats = {};

    teachers.forEach(t => {
      stats[t.name] = {
        name: t.name,
        gender: t.gender,
        active: t.active,
        exempt: t.exempt,
        weekday: 0,
        weekend: 0,
        etut: 0,
        totalDuties: 0,
        totalPoints: 0
      };
    });

    days.forEach(rawDay => {
      const d = this.migrateDayObject(rawDay);
      if (d.isClosed) return;

      const assignees = activeColIds.map(colId => ({ name: d[colId], isEtut: false }));
      assignees.push({ name: d.etut, isEtut: true });

      assignees.forEach(a => {
        if (!a.name) return;
        if (!stats[a.name]) {
          stats[a.name] = {
            name: a.name,
            gender: 'E',
            active: true,
            exempt: false,
            weekday: 0,
            weekend: 0,
            etut: 0,
            totalDuties: 0,
            totalPoints: 0
          };
        }

        const tStat = stats[a.name];
        if (a.isEtut) {
          tStat.etut++;
        } else {
          tStat.totalDuties++;
          if (d.isWeekend) {
            tStat.weekend++;
          } else {
            tStat.weekday++;
          }
        }
      });
    });

    // Puan hesapla (MEB formülü: Nöbet + Etüt/2)
    Object.values(stats).forEach(s => {
      s.totalPoints = s.totalDuties + (s.etut / 2);
    });

    return stats;
  }

  // Varsayılan Öğretmen Kadrosu (2026 KASIM AYI.xlsx dosyasından alınmış orijinal kadro)
  getDefaultTeachers() {
    return [
      // KIZ PANSİYONU (8 Öğretmen)
      { id: 'f1', name: 'SERPİL KARABULUT', gender: 'K', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'f2', name: 'DUYSAL ÇELİK', gender: 'K', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'f3', name: 'FADİME NUR GÜÇLÜ', gender: 'K', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'f4', name: 'ŞÜKRİYE KANTAROĞLU', gender: 'K', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'f5', name: 'SEMA BAŞ', gender: 'K', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'f6', name: 'GÜLSÜM KAMBEROĞLU', gender: 'K', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'f7', name: 'GÖZDE DEMİR', gender: 'K', etutEligible: false, active: false, exempt: true, blockedDates: [], blockedDays: [] },
      { id: 'f8', name: 'Sena SEZGİN KÜÇÜK', gender: 'K', etutEligible: false, active: false, exempt: true, blockedDates: [], blockedDays: [] },

      // ERKEK PANSİYONU (16 Öğretmen)
      { id: 'm1', name: 'M. BURAK KARABULUT', gender: 'E', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'm2', name: 'H. HÜSEYİN İŞLER', gender: 'E', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'm3', name: 'ALİ ENES ÖZSOY', gender: 'E', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'm4', name: 'HAYRULLAH YILDIRIM', gender: 'E', etutEligible: true, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'm5', name: 'HÜSEYİN SOYER', gender: 'E', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'm6', name: 'ONUR KILIÇ', gender: 'E', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'm7', name: 'BURAK AŞCI', gender: 'E', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'm8', name: 'NEBİ DEMİR', gender: 'E', etutEligible: true, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'm9', name: 'SAMET CAN DOĞAN', gender: 'E', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'm10', name: 'MEHMET DEMİREL', gender: 'E', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'm11', name: 'GAFFAR KESKİN', gender: 'E', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'm12', name: 'AŞKIN MUTLU', gender: 'E', etutEligible: true, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'm13', name: 'BAYRAM TEMUR', gender: 'E', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'm14', name: 'AHMET KÜLCÜ', gender: 'E', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'm15', name: 'YÜCEL DOĞUKAN GÖKALP', gender: 'E', etutEligible: false, active: true, exempt: false, blockedDates: [], blockedDays: [] },
      { id: 'm16', name: 'YUNUS DİKİLİTAŞ', gender: 'E', etutEligible: false, active: false, exempt: true, blockedDates: [], blockedDays: [] }
    ];
  }

  // Varsayılan Tatil Günleri (Kasım 2026 Ara Tatili: 14 - 21 Kasım)
  getDefaultClosedDates(year = 2026, monthIndex = 10) {
    const closed = {};
    if (year === 2026 && monthIndex === 10) {
      for (let d = 14; d <= 21; d++) {
        closed[this.formatDateKey(2026, 10, d)] = 'ARA TATİL';
      }
    }
    return closed;
  }
}

if (typeof window !== 'undefined') window.dutyScheduler = new DutyScheduler();
if (typeof module !== 'undefined' && module.exports) module.exports = DutyScheduler;
