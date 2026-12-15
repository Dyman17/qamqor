import { IsBoolean, IsIn, IsString, Length } from 'class-validator';

/** Body of PUT /push/installations/:id. The owner and the farm are NOT here: they come from the token and x-farm-id. */
export class PutInstallationDto {
  /** FCM device token (opaque, ~160-200 chars). Never logged, never returned. */
  @IsString()
  @Length(16, 4096)
  token!: string;

  @IsIn(['ru', 'kk'])
  locale!: 'ru' | 'kk';

  @IsBoolean()
  consent!: boolean;
}

export interface InstallationDto {
  id: string;
  farmId: string;
  locale: 'ru' | 'kk';
  consent: boolean;
  /** When the subscription lapses unless the app renews it (a PUT at start-up and after a token rotation). */
  expiresAt: string;
  /** false = the server has no push credentials: nothing will be delivered, the app must say so. */
  available: boolean;
}
