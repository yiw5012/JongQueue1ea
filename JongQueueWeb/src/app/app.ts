import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Subscription } from 'rxjs';
import {
  AppNotification,
  BookingRequest,
  BookingService,
  CurrentUser,
  UserRole,
} from './service/booking.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, RouterOutlet, RouterLink, RouterLinkActive],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit, OnDestroy {
  private service = inject(BookingService);
  private cdr = inject(ChangeDetectorRef); // เพิ่มตัวช่วยอัปเดตหน้าจอ
  private subscriptions = new Subscription();

  currentUser: CurrentUser | null = null;
  role: UserRole = 'user';
  bookings: BookingRequest[] = [];
  notifications: AppNotification[] = [];

  toastMessage = '';
  isLoading = false;
  showNotifications = false;

  ngOnInit(): void {
    this.service.initLine();

    this.subscriptions.add(
      this.service.currentUser$.subscribe((user) => {
        this.currentUser = user;
        this.cdr.detectChanges();
      })
    );
    this.subscriptions.add(
      this.service.role$.subscribe((role) => {
        this.role = role;
        this.cdr.detectChanges();
      })
    );
    this.subscriptions.add(
      this.service.bookings$.subscribe((items) => {
        this.bookings = items;
        this.cdr.detectChanges();
      })
    );
    this.subscriptions.add(
      this.service.notifications$.subscribe((items) => {
        this.notifications = items;
        this.cdr.detectChanges();
      })
    );
    this.subscriptions.add(
      this.service.toast$.subscribe((msg) => {
        this.toastMessage = msg;
        this.cdr.detectChanges();
      })
    );
    this.subscriptions.add(
      this.service.loading$.subscribe((loading) => {
        this.isLoading = loading;
        this.cdr.detectChanges(); // บังคับให้เอาหน้าหมุนๆ ออกทันทีเมื่อเป็น false
      })
    );
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  get pendingCount(): number {
    if (!Array.isArray(this.bookings)) return 0;
    return this.bookings.filter((item) => item.status === 'รออนุมัติ').length;
  }

  get isAdmin(): boolean {
    return this.role === 'admin';
  }

  loginWithLine(): void {
    this.service.loginWithLine();
  }

  refreshData(): void {
    this.service.loadData();
    this.service.toast('อัปเดตข้อมูลล่าสุดแล้ว');
  }

  toggleNotifications(): void {
    this.showNotifications = !this.showNotifications;
  }
}