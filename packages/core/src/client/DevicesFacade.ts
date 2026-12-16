import type { RegisterDeviceForPushNotificationsRequest } from '@salesforce/chat-sdk-types';
import type { HttpClient } from '../http/HttpClient';

/** `client.devices.*` — thin pass-through to {@link HttpClient}'s push-notification-registration
 * methods. `ChatClient` creates it; read it from `client.devices`. */
export class DevicesFacade {
  /** @param http - The client that sends the requests. */
  constructor(private readonly http: HttpClient) {}

  /**
   * Registers a device to receive push notifications.
   *
   * @param request - The push service (`APNS` or `FCM`) and the device token it issued.
   * @returns A promise that resolves when the service accepts the registration.
   * @throws {@link ApiError} When the service answers with a non-2xx status.
   * @throws {@link MissingAuthAdapterError} When the client has no `AuthAdapter`.
   * @throws {@link UnsupportedCapabilityError} When the active operation set marks this call
   * unsupported.
   *
   * @example
   * ```ts
   * await client.devices.register({ pushServiceProvider: 'FCM', deviceToken });
   * ```
   */
  register(request: RegisterDeviceForPushNotificationsRequest): Promise<void> {
    return this.http.registerDevice(request);
  }

  /**
   * Removes the device's push notification registration. Takes no arguments: the request has
   * no body, only the access token.
   *
   * @returns A promise that resolves when the service accepts the request.
   * @throws {@link ApiError} When the service answers with a non-2xx status.
   * @throws {@link MissingAuthAdapterError} When the client has no `AuthAdapter`.
   * @throws {@link UnsupportedCapabilityError} When the active operation set marks this call
   * unsupported.
   */
  unregister(): Promise<void> {
    return this.http.unregisterDevice();
  }
}
