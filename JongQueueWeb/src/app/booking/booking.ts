import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, inject, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { BookingRequest, BookingService, Vehicle } from '../service/booking.service';

interface TimeSlot {
  start: string;
  end: string;
}

interface DateOption {
  value: string;
  day: string;
  date: string;
  weekday: string;
}

interface VehicleAvailability {
  vehicleId: string;
  vehicleName: string;
  isAvailable: boolean;
}

// สถานะการจองที่ถือว่ายังใช้งานรถอยู่ (ขัดแย้งกับการจองใหม่)
const BOOKED_STATUSES = ['รออนุมัติ', 'อนุมัติแล้ว', 'assigned', 'approved', 'pending'];
// สถานะที่ถือว่าจองไม่สำเร็จ (ไม่ขัดแย้ง)
const CANCELLED_STATUSES = ['ปฏิเสธ', 'can', 'cancelled', 'rejected'];

@Component({
  selector: 'app-booking',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './booking.html',
  styleUrl: './booking.css',
})
export class Booking implements OnInit, OnDestroy {
  // --- ข้อมูลหลักจากระบบ ---
  vehicles: Vehicle[] = [];
  bookings: BookingRequest[] = [];
  private subscriptions = new Subscription();

  // --- ตัวเลือกวันที่และเวลา ---
  dateOptions: DateOption[] = [];
  timeSlots: TimeSlot[] = [];

  // --- สถานะฟอร์มการจอง ---
  bookingStep = 1;
  date = '';
  start = '';
  end = '';
  purpose = '';
  destination = '';
  passengers = 1;
  selectedVehicleId: string | null = null;

  // --- สถานะควบคุม UI ---
  timeSlotSelected = false;
  rangeAnchor = '';
  isSubmitting = false;


  private service = inject(BookingService);
  private cdr = inject(ChangeDetectorRef); // เพิ่มตัวช่วยอัปเดตหน้าจอ


  ngOnInit(): void {
    this.buildDateOptions();
    this.buildTimeSlots();

    if (this.dateOptions.length > 0) {
      this.date = this.dateOptions[0].value;
    }

    // โหลดข้อมูลจะถูกจัดการโดย initLine() → authenticateUser() หลังจากล็อกอิน LINE เรียบร้อยแล้ว

    this.subscriptions.add(
      this.service.vehicles$.subscribe((items) => {
        this.vehicles = items;
        this.cdr.detectChanges(); // อัปเดตช่องเวลาทันทีที่ข้อมูลรถมาถึง
      })
    );
    this.subscriptions.add(
      this.service.bookings$.subscribe((items) => {
        this.bookings = items;
        this.cdr.detectChanges(); // อัปเดตสถานะว่างทันทีที่ข้อมูลการจองมาถึง
      })
    );
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  // ==========================================
  // 1. การสร้างตัวเลือกวันที่และเวลา
  // ==========================================

  private buildDateOptions(): void {
    const base = new Date();
    base.setHours(12, 0, 0, 0);

    this.dateOptions = Array.from({ length: 7 }, (_, index) => {
      const day = new Date(base);
      day.setDate(base.getDate() + index);

      const year = day.getFullYear();
      const month = String(day.getMonth() + 1).padStart(2, '0');
      const dateNum = String(day.getDate()).padStart(2, '0');

      return {
        value: `${year}-${month}-${dateNum}`,
        day: day.toLocaleDateString('th-TH', { day: '2-digit' }),
        date: day.toLocaleDateString('th-TH', { day: 'numeric', month: 'short' }),
        weekday: index === 0 ? 'วันนี้' : day.toLocaleDateString('th-TH', { weekday: 'short' }),
      };
    });
  }

  private buildTimeSlots(): void {
    // สร้างช่วงเวลา 08:00 - 18:00 น. (10 ช่วงเวลา)
    this.timeSlots = Array.from({ length: 10 }, (_, index) => {
      const hour = 8 + index;
      return {
        start: `${String(hour).padStart(2, '0')}:00`,
        end: `${String(hour + 1).padStart(2, '0')}:00`,
      };
    });
  }

  // ==========================================
  // 2. การจัดการเลือกวันที่และช่วงเวลา
  // ==========================================

  selectDate(value: string): void {
    this.date = value;
    this.clearTimeSelection();
    // รีเฟรชข้อมูลการจองเมื่อเปลี่ยนวันที่ เพื่อให้สถานะรถถูกต้องเสมอ
    this.service.loadData();
  }

  clearTimeSelection(): void {
    this.start = '';
    this.end = '';
    this.rangeAnchor = '';
    this.timeSlotSelected = false;
    this.selectedVehicleId = null;
  }

  selectTimeSlot(slot: TimeSlot): void {
    const isSelectingRange = this.rangeAnchor !== '' && this.start === this.end.replace(/^(\d+)/, (m) => String(Number(m) - 1).padStart(2, '0'));

    // หากยังไม่เคยเลือก หรือเลือกครบช่วงแล้ว (มากกว่า 1 ชม.) ให้เริ่มจุดเริ่มต้นใหม่
    if (!this.rangeAnchor || !isSelectingRange) {
      this.rangeAnchor = slot.start;
      this.start = slot.start;
      this.end = slot.end;
    } else {
      const anchorIndex = this.timeSlots.findIndex((item) => item.start === this.rangeAnchor);
      const targetIndex = this.timeSlots.findIndex((item) => item.start === slot.start);

      const firstIndex = Math.min(anchorIndex, targetIndex);
      const lastIndex = Math.max(anchorIndex, targetIndex);
      const rangeStart = this.timeSlots[firstIndex];
      const rangeEnd = this.timeSlots[lastIndex];

      if (!rangeStart || !rangeEnd) return;

      // ตรวจสอบว่าในช่วงเวลาที่ลากคลุม มีรถว่างอย่างน้อย 1 คันตลอดทั้งช่วงหรือไม่
      const availability = this.getAvailableVehicles(rangeStart.start, rangeEnd.end);
      const hasAvailableCar = availability.some((v) => v.isAvailable);

      if (!hasAvailableCar) {
        this.service.toast(
          `ไม่มีรถคันไหนว่างครบช่วง ${rangeStart.start}-${rangeEnd.end} น. กรุณาเลือกช่วงเวลาอื่น`
        );
        return;
      }

      // แจ้งเตือนถ้ามีรถว่างไม่ครบทุกคันในช่วงเวลาที่เลือก
      const availableCount = availability.filter((v) => v.isAvailable).length;
      if (availableCount < this.activeVehicles.length) {
        const availableNames = availability
          .filter((v) => v.isAvailable)
          .map((v) => v.vehicleName)
          .join(', ');
        this.service.toast(
          `ช่วงนี้มีรถว่าง ${availableCount} คัน (${availableNames}) รถคันอื่นถูกจองไปแล้วบางชั่วโมง`
        );
      }

      this.start = rangeStart.start;
      this.end = rangeEnd.end;
      this.rangeAnchor = ''; // รีเซ็ตจุดยึดเพื่อให้การคลิกครั้งถัดไปเป็นการเลือกใหม่
    }

    this.timeSlotSelected = true;
    this.selectedVehicleId = null;
  }

  // ==========================================
  // 3. ข้อมูลคำนวณ (Getters) & การตรวจสอบสถานะ
  // ==========================================

  get activeVehicles(): Vehicle[] {
    return this.vehicles.filter((vehicle) => vehicle.active);
  }

  get availableVehicles(): Vehicle[] {
    return this.activeVehicles.filter((vehicle) => this.isAvailable(vehicle.id));
  }

  // เรียงรถที่ว่างในช่วงเวลาที่เลือกขึ้นมาก่อน ตามด้วยรถที่ไม่ว่าง
  get sortedVehicles(): Vehicle[] {
    const available = this.activeVehicles.filter((vehicle) => this.isAvailable(vehicle.id));
    const unavailable = this.activeVehicles.filter((vehicle) => !this.isAvailable(vehicle.id));
    return [...available, ...unavailable];
  }

  get canGoNext(): boolean {
    return Boolean(this.date && this.timeSlotSelected && this.start && this.end);
  }

  get selectedDurationHours(): number {
    if (!this.start || !this.end) return 0;
    const startHour = Number(this.start.slice(0, 2));
    const endHour = Number(this.end.slice(0, 2));
    return Math.max(0, endHour - startHour);
  }

  // ตรวจสอบว่ารถคันหนึ่งว่างในช่วงเวลาหรือไม่ (ใช้ภายใน)
  private isVehicleAvailable(vehicleId: string, start: string, end: string): boolean {
    if (!Array.isArray(this.bookings)) return true; // ข้อมูลยังไม่โหลด ให้ถือว่าว่าง (ปลอดภัยกว่า)
    return !this.bookings.some(
      (item) =>
        String(item.vehicleId) === String(vehicleId) &&
        item.date === this.date &&
        BOOKED_STATUSES.includes(item.status) &&
        start < item.end &&
        end > item.start
    );
  }

  // คืนค่ารายชื่อรถทั้งหมดพร้อมสถานะว่างในช่วงเวลาที่ระบุ
  getAvailableVehicles(start: string, end: string): VehicleAvailability[] {
    return this.activeVehicles.map((vehicle) => ({
      vehicleId: vehicle.id,
      vehicleName: vehicle.name,
      isAvailable: this.isVehicleAvailable(vehicle.id, start, end),
    }));
  }

  isAvailable(vehicleId: string): boolean {
    if (!this.date || !this.start || !this.end) return true;
    return this.isVehicleAvailable(vehicleId, this.start, this.end);
  }

  isSelectedSlot(slot: TimeSlot): boolean {
    return Boolean(this.start && this.end && slot.start >= this.start && slot.end <= this.end);
  }

  availableVehicleCountForSlot(slot: TimeSlot): number {
    return this.getAvailableVehicles(slot.start, slot.end).filter(
      (v) => v.isAvailable
    ).length;
  }

  getAvailableVehicleNames(slot: TimeSlot): string[] {
    return this.getAvailableVehicles(slot.start, slot.end)
      .filter((v) => v.isAvailable)
      .map((v) => v.vehicleName);
  }

  slotStatus(slot: TimeSlot): string {
    if (!this.activeVehicles.length) return 'ไม่มีรถใช้งาน';
    const count = this.availableVehicleCountForSlot(slot);
    if (count === 0) return 'ถูกจองแล้ว';
    const names = this.getAvailableVehicleNames(slot);
    return count >= this.activeVehicles.length
      ? `ว่างทั้งหมด ${count} คัน`
      : `ว่าง ${count} คัน (${names.join(', ')})`;
  }

  // ==========================================
  // 4. การเลือกยานพาหนะและส่งคำขอจอง
  // ==========================================

  onPassengersChange(): void {
    // ถ้ารถที่เลือกไว้มีที่นั่งน้อยกว่าจำนวนผู้โดยสารที่แก้ใหม่ ให้ยกเลิกการเลือกรถคันนั้น
    if (this.selectedVehicleId) {
      const selectedCar = this.vehicles.find((v) => v.id === this.selectedVehicleId);
      if (selectedCar && selectedCar.seats < (this.passengers || 1)) {
        this.selectedVehicleId = null;
      }
    }
  }

  selectVehicle(id: string): void {
    const vehicle = this.vehicles.find((v) => v.id === id);
    if (!vehicle) return;

    const isEnoughSeats = vehicle.seats >= (this.passengers || 1);
    if (this.isAvailable(id) && isEnoughSeats) {
      this.selectedVehicleId = id;
    }
  }

  goToNextStep(): void {
    if (!this.canGoNext) {
      this.service.toast('กรุณาเลือกวันที่และช่วงเวลาที่ว่าง');
      return;
    }
    this.bookingStep = 2;
  }

  goBackToTime(): void {
    this.bookingStep = 1;
  }

  submitBooking(): void {
    if (this.isSubmitting) return;

    if (!this.selectedVehicleId || !this.purpose.trim() || !this.destination.trim()) {
      this.service.toast('กรุณากรอกข้อมูลให้ครบถ้วนและเลือกรถที่ว่าง');
      return;
    }

    const user = this.service.currentUser$.value;
    const payload: Partial<BookingRequest> = {
      date: this.date,
      start: this.start,
      end: this.end,
      vehicleId: this.selectedVehicleId,
      requesterId: user?.id ?? '',
      requesterLineUserId: user?.lineUserId ?? '',
      requester: user?.displayName ?? '',
      purpose: this.purpose.trim(),
      destination: this.destination.trim(),
      passengers: this.passengers || 1,
    };

    const request = this.service.createBooking(payload as BookingRequest);
    if (!request) return;

    this.isSubmitting = true;
    request.subscribe({
      next: (booking) => {
        this.bookings = [...(Array.isArray(this.bookings) ? this.bookings : []), booking];
        this.resetFormAfterSubmit();
        this.service.toast('ส่งคำขอจองเรียบร้อยแล้ว');
      },
      error: (response) => {
        this.isSubmitting = false;
        if (response.status === 409) {
          this.service.toast('รถคันนี้ถูกจองไปแล้ว กรุณาเลือกรถคันอื่นหรือช่วงเวลาอื่น');
        } else {
          this.service.toast(response.error?.error || 'ไม่สามารถส่งคำขอจองได้');
        }
      },
    });
  }

  private resetFormAfterSubmit(): void {
    this.isSubmitting = false;
    this.bookingStep = 1;
    this.clearTimeSelection();
    this.purpose = '';
    this.destination = '';
    this.passengers = 1;
  }
}