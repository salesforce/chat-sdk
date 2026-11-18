import type { RegisterDeviceForPushNotificationsRequest } from '@salesforce/chat-sdk-types';
import type { HttpClient } from '../http/HttpClient';

/** `client.devices.*` — thin pass-through to {@link HttpClient}'s push-notification-registration
 * methods. */
export class DevicesFacade {
  constructor(private readonly http: HttpClient) {}

  register(request: RegisterDeviceForPushNotificationsRequest): Promise<void> {
    return this.http.registerDevice(request);
  }

  unregister(): Promise<void> {
    return this.http.unregisterDevice();
  }
}
