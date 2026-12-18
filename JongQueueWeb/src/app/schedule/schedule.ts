import { CommonModule } from '@angular/common';
import { Component, inject, OnDestroy } from '@angular/core';
import { Subscription } from 'rxjs';
import { BookingRequest, BookingService, Vehicle } from '../service/booking.service';

@Component({
  imports: [CommonModule],
  selector: 'app-schedule',
  templateUrl: './schedule.html',
  styleUrl: './schedule.css',
})
export class Schedule implements OnDestroy {
  service = inject(BookingService);
  today = new Date().toISOString().slice(0, 10);
  bookings: BookingRequest[] = [];
  vehicles: Vehicle[] = [];
  drivers: { id: string; name: string }[] = [];
  notifications: { id: string; icon: string; title: string; text: string; time: string }[] = [];

  private subscriptions = new Subscription();

  constructor() {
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
      this.service.notifications$.subscribe((items) => (this.notifications = items))
    );
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  get todaySchedule() {
    if (!Array.isArray(this.bookings)) return [];
    return this.bookings
      .filter((item) => item.date === this.today && item.status === 'อนุมัติแล้ว')
      .sort((a, b) => a.start.localeCompare(b.start));
  }
  vehicleName(id: string) {
    return this.vehicles.find((vehicle) => vehicle.id === id)?.name ?? '-';
  }
  plate(id: string) {
    return this.vehicles.find((vehicle) => vehicle.id === id)?.plate ?? '-';
  }
  driverName(id?: string) {
    return this.drivers.find((driver) => driver.id === id)?.name ?? 'ยังไม่กำหนด';
  }
}
