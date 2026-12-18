import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import {
  BookingRequest,
  BookingService,
  Driver,
  UserRole,
  Vehicle,
} from '../service/booking.service';

@Component({
  selector: 'app-requests',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './requests.html',
  styleUrl: './requests.css',
})
export class Requests implements OnInit, OnDestroy {
  private service = inject(BookingService);
  private subscriptions = new Subscription();

  // --- ข้อมูลหลักจาก Service ---
  bookings: BookingRequest[] = [];
  vehicles: Vehicle[] = [];
  drivers: Driver[] = [];
  role: UserRole = 'user';

  // สถานะที่ถือว่ารออนุมัติ (รองรับทั้งภาษาไทยและภาษาอังกฤษ)
  private readonly PENDING_STATUSES = ['รออนุมัติ', 'pending'];

  // --- สถานะควบคุมฟอร์มและการทำงาน ---
  assignments: Record<string | number, string> = {};
  processingIds = new Set<string | number>(); // เก็บ ID รายการที่กำลังกดอนุมัติ/ปฏิเสธ เพื่อป้องกันการกดซ้ำ

  ngOnInit(): void {
    // โหลดข้อมูลจะถูกจัดการโดย initLine() → authenticateUser() หลังจากล็อกอิน LINE เรียบร้อยแล้ว

    this.subscriptions.add(
      this.service.bookings$.subscribe((items) => (this.bookings = items))
    );
    this.subscriptions.add(
      this.service.vehicles$.subscribe((items) => (this.vehicles = items))
    );
    this.subscriptions.add(
      this.service.drivers$.subscribe((items) => (this.drivers = items))
    );
    this.subscriptions.add(
      this.service.role$.subscribe((role) => (this.role = role))
    );
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  // ==========================================
  // 1. Getters & Helper Functions
  // ==========================================

  get pendingBookings(): BookingRequest[] {
    if (!Array.isArray(this.bookings)) return [];
    return this.bookings.filter((item) => this.PENDING_STATUSES.includes(item.status));
  }

  isProcessing(id: string | number): boolean {
    return this.processingIds.has(id);
  }

  vehicleName(id: string): string {
    return this.vehicles.find((vehicle) => vehicle.id === id)?.name ?? '-';
  }

  plate(id: string): string {
    return this.vehicles.find((vehicle) => vehicle.id === id)?.plate ?? '-';
  }

  driverName(id?: string): string {
    return this.drivers.find((driver) => driver.id === id)?.name ?? 'ยังไม่กำหนด';
  }

  // ==========================================
  // 2. การอนุมัติและปฏิเสธคำขอ
  // ==========================================

  approve(item: BookingRequest): void {
    if (this.isProcessing(item.id)) return;

    const driverId = this.assignments[item.id];
    if (!driverId) {
      this.service.toast('กรุณาเลือกคนขับก่อนอนุมัติ');
      return;
    }

    this.processingIds.add(item.id);

    this.service.approve(item, driverId).subscribe({
      next: () => {
        this.processingIds.delete(item.id);
        delete this.assignments[item.id];
        this.updateLocalBookingStatus(item.id, 'อนุมัติแล้ว', driverId);
        this.service.toast(`อนุมัติแล้วและมอบหมายให้ ${this.driverName(driverId)}`);
      },
      error: (response) => {
        this.processingIds.delete(item.id);
        this.service.toast(response.error?.error || 'ไม่สามารถอนุมัติคำขอได้');
      },
    });
  }

  reject(item: BookingRequest): void {
    if (this.isProcessing(item.id)) return;

    this.processingIds.add(item.id);

    this.service.reject(item).subscribe({
      next: () => {
        this.processingIds.delete(item.id);
        delete this.assignments[item.id];
        this.updateLocalBookingStatus(item.id, 'ปฏิเสธ');
        this.service.toast('ปฏิเสธคำขอจองแล้ว');
      },
      error: (response) => {
        this.processingIds.delete(item.id);
        this.service.toast(response.error?.error || 'ไม่สามารถปฏิเสธคำขอได้');
      },
    });
  }

  // อัปเดตสถานะใน BehaviorSubject ส่วนกลาง เพื่อให้ทุกหน้า (เช่น ตารางเดินรถ, Badge แจ้งเตือน) อัปเดตทันที
  private updateLocalBookingStatus(
    bookingId: string | number,
    status: 'อนุมัติแล้ว' | 'ปฏิเสธ',
    driverId?: string
  ): void {
    if (!Array.isArray(this.bookings)) return;
    const updatedList = this.bookings.map((booking) =>
      booking.id === bookingId
        ? { ...booking, status, ...(driverId ? { driverId } : {}) }
        : booking
    );
    this.service.bookings$.next(updatedList);
  }
}