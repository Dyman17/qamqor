import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  /** JWT expiry (seconds since epoch); used to end long-lived SSE streams. */
  tokenExp?: number;
  /** JWT `iat` (seconds); lets an open SSE stream notice a later logout-all / password change. */
  tokenIat?: number;
}

export const CurrentUser = createParamDecorator(
  (data: unknown, ctx: ExecutionContext): AuthenticatedUser => {
    const request = ctx.switchToHttp().getRequest();
    return request.user;
  },
);

