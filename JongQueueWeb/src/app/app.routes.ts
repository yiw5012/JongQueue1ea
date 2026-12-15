import { Routes } from '@angular/router';
import { Booking } from './booking/booking';
import { Requests } from './requests/requests';
import { Schedule } from './schedule/schedule';

export const routes: Routes = [
  
    
      { path: '', redirectTo: 'booking', pathMatch: 'full' },
      { path: 'booking', component: Booking },
      { path: 'requests', component: Requests },
      { path: 'schedule', component: Schedule },
      { path: 'bookings', redirectTo: 'booking', pathMatch: 'full' },
      { path: '**', redirectTo: 'booking' },
    
  
];
