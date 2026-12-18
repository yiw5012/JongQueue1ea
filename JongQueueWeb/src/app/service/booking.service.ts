import { isPlatformBrowser } from '@angular/common';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, PLATFORM_ID, inject } from '@angular/core';
import { BehaviorSubject, Observable, catchError, finalize, forkJoin, map, of, timeout } from 'rxjs';
import { environment } from '../../environments/environment';

// ==========================================
// 1. Interfaces & Types
// ==========================================

export type UserRole = 'user' | 'admin' | 'driver';
export type BookingStatus = 'รออนุมัติ' | 'อนุมัติแล้ว' | 'ปฏิเสธ';

export interface Vehicle {
  id: string;
  name: string;
  plate: string;
  type: string;
  seats: number;
  color: string;
  active: boolean;
}

export interface Driver {
  id: string;
  name: string;
  phone: string;
  lineUserId: string;
}

export interface BookingRequest {
  id: string | number;
  date: string;
  start: string;
  end: string;
  vehicleId: string;
  requesterId?: string;
  requesterLineUserId?: string;
  requester: string;
  purpose: string;
  destination: string;
  passengers: number;
  status: BookingStatus;
  statusThai?: string;
  driverId?: string;
}

export interface CurrentUser {
  id: string;
  displayName: string;
  lineUserId: string;
  role: UserRole;
  phone: string;
}

export interface AppNotification {
  id: string;
  icon: string;
  title: string;
  text: string;
  time: string;
}

interface RawNotification {
  id: string;
  event: string;
  status: string;
  payload: Record<string, unknown>;
  createdAt: string | null;
}

declare const liff: {
  init(options: { liffId: string }): Promise<void>;
  isInClient(): boolean;
  isLoggedIn(): boolean;
  login(): void;
  getIDToken(): string | null;
};

// ==========================================
// 2. Service Implementation
// ==========================================

@Injectable({ providedIn: 'root' })
export class BookingService {
  private http = inject(HttpClient);
  private platformId = inject(PLATFORM_ID);

  readonly apiUrl = environment.apiUrl;
  private readonly liffId = environment.liffId;

  private lineIdToken = '';
  private toastTimer: number | null = null;

  // --- State Streams ---
  readonly role$ = new BehaviorSubject<UserRole>('user');
  readonly currentUser$ = new BehaviorSubject<CurrentUser | null>(null);
  readonly vehicles$ = new BehaviorSubject<Vehicle[]>([]);
  readonly drivers$ = new BehaviorSubject<Driver[]>([]);
  readonly bookings$ = new BehaviorSubject<BookingRequest[]>([]);
  readonly notifications$ = new BehaviorSubject<AppNotification[]>([]);
  readonly toast$ = new BehaviorSubject<string>('');
  readonly loading$ = new BehaviorSubject<boolean>(false);

  // ==========================================
  // 3. การยืนยันตัวตน (LINE LIFF)
  // ==========================================

 // ==========================================
  // 3. การยืนยันตัวตน (LINE LIFF)
  // ==========================================

  async initLine(): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) return;

    if (typeof liff === 'undefined') return;

    try {
      // 1. เชื่อมต่อ LINE LIFF
      await liff.init({ liffId: this.liffId });

      if (!liff.isLoggedIn()) {
        if (liff.isInClient()) {
          liff.login();
        }
        return;
      }

      this.lineIdToken = liff.getIDToken() || '';
      if (!this.lineIdToken) {
        this.toast('ไม่พบ LINE ID Token กรุณาเข้าสู่ระบบใหม่');
        return;
      }

      // 2. โหลดข้อมูลหลังจากล็อกอิน LINE เรียบร้อยแล้วเท่านั้น
      this.authenticateUser();
    } catch {
      this.toast('ไม่สามารถเชื่อมต่อระบบ LINE Login ได้');
    }
  }

  private authenticateUser(): void {
    this.http
      .post<CurrentUser>(`${this.apiUrl}/auth/me`, { idToken: this.lineIdToken })
      .pipe(timeout(8000))
      .subscribe({
        next: (user) => {
          this.currentUser$.next(user);
          this.role$.next(user.role || 'user');
          this.loadData();
        },
        error: (response) => {
          this.loading$.next(false);
          this.toast(response.error?.error || 'ไม่สามารถยืนยันตัวตนผ่าน LINE ได้');
        },
      });
  }

  loginWithLine(): void {
    if (isPlatformBrowser(this.platformId) && typeof liff !== 'undefined') {
      liff.login();
    }
  }

  // ==========================================
  // 4. การโหลดข้อมูลทั้งหมด (ใช้ forkJoin จัดการพร้อมกัน)
  // ==========================================

  loadData(): void {
    const options = this.getAuthHeaders();
    
    // 1. จุดนี้คือจุดที่สั่งให้หน้าจอเริ่มหมุน (true)
    this.loading$.next(true);
    const safetyTimer = isPlatformBrowser(this.platformId)
      ? window.setTimeout(() => this.loading$.next(false), 8500)
      : null;
    forkJoin({
      vehicles: this.http.get<Vehicle[]>(`${this.apiUrl}/vehicles`, options).pipe(
        timeout(8000),
        catchError(() => of([]))
      ),
      drivers: this.http.get<Driver[]>(`${this.apiUrl}/drivers`, options).pipe(
        timeout(8000),
        catchError(() => of([]))
      ),
      bookings: this.http.get<{ bookings: BookingRequest[]; pagination: any }>(`${this.apiUrl}/bookings`, options).pipe(
        timeout(8000),
        catchError(() => of({ bookings: [], pagination: {} })),
        map((res) => res.bookings)
      ),
      notifications: this.http.get<RawNotification[]>(`${this.apiUrl}/notifications`, options).pipe(
        timeout(8000),
        catchError(() => of([]))
      ),
    })
      // 2. จุดนี้คือจุดที่ "ปลดล็อกเป็น false" (หยุดหมุน) เมื่อโหลดเสร็จหรือครบ 8 วินาที
      .pipe(finalize(() => {
        if (safetyTimer) window.clearTimeout(safetyTimer);
        this.loading$.next(false);
      }))
      .subscribe(({ vehicles, drivers, bookings, notifications }) => {
        this.vehicles$.next(vehicles);
        this.drivers$.next(drivers);
        this.bookings$.next(bookings);
        this.notifications$.next(this.mapNotifications(notifications));
      });
  }

  private mapNotifications(items: RawNotification[]): AppNotification[] {
    const eventTitles: Record<string, string> = {
      booking_assigned: 'มอบหมายงานขับรถ',
      booking_approved: 'อนุมัติการจอง',
      booking_created: 'มีคำขอจองใหม่',
      booking_rejected: 'ปฏิเสธคำขอจอง',
    };

    return items.map((item) => ({
      id: item.id,
      icon: item.status === 'failed' ? '!' : item.status === 'sent' ? '✓' : '•',
      title: eventTitles[item.event] || item.event,
      text: String(item.payload?.['destination'] ?? item.payload?.['purpose'] ?? 'รายการการแจ้งเตือน'),
      time: item.createdAt ? new Date(item.createdAt).toLocaleString('th-TH') : '-',
    }));
  }

  // ==========================================
  // 5. คำสั่งจัดการการจอง (Create / Approve / Reject)
  // ==========================================

  createBooking(body: Omit<BookingRequest, 'id' | 'status'>): Observable<BookingRequest> | null {
    if (!this.lineIdToken) {
      this.toast('กรุณาเข้าสู่ระบบผ่าน LINE ก่อนส่งคำขอจอง');
      this.loginWithLine();
      return null;
    }

    return this.http.post<BookingRequest>(`${this.apiUrl}/bookings`, body, this.getAuthHeaders());
  }

  approve(booking: BookingRequest, driverId: string): Observable<unknown> {
    const actorId = this.currentUser$.value?.id ?? '';
    return this.http.patch(
      `${this.apiUrl}/bookings/${booking.id}/approve`,
      { driverId, actorId },
      this.getAuthHeaders()
    );
  }

  reject(booking: BookingRequest): Observable<unknown> {
    const actorId = this.currentUser$.value?.id ?? '';
    return this.http.patch(
      `${this.apiUrl}/bookings/${booking.id}/reject`,
      { actorId },
      this.getAuthHeaders()
    );
  }

  // ==========================================
  // 6. Helper Utilities
  // ==========================================

  private getAuthHeaders(): { headers?: HttpHeaders } {
    if (!this.lineIdToken) return {};
    return {
      headers: new HttpHeaders({ Authorization: `Bearer ${this.lineIdToken}` }),
    };
  }

  toast(message: string): void {
    this.toast$.next(message);

    if (isPlatformBrowser(this.platformId)) {
      if (this.toastTimer) {
        window.clearTimeout(this.toastTimer);
      }
      this.toastTimer = window.setTimeout(() => {
        this.toast$.next('');
        this.toastTimer = null;
      }, 3200);
    }
  }
}