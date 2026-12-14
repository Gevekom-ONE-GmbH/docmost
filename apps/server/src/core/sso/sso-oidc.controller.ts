import {
  Controller,
  Get,
  Logger,
  Param,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';
import { Workspace } from '@docmost/db/types/entity.types';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { EnvironmentService } from '../../integrations/environment/environment.service';
import { setAuthCookie } from '../auth/auth.util';
import {
  SSO_COOKIE_PATH,
  SSO_STATE_COOKIE,
  SSO_STATE_TTL_SECONDS,
  SsoErrorCode,
  SsoLoginError,
  ssoErrorLocation,
} from './sso.constants';
import { SsoFlowService } from './services/sso-flow.service';

/**
 * Browser-facing OIDC endpoints (no auth guard: these establish the session).
 * Every outcome is a 302; failures go to /sso/error?code=<code> and details
 * are only logged.
 */
@Controller('sso/oidc')
export class SsoOidcController {
  private readonly logger = new Logger(SsoOidcController.name);

  constructor(
    private readonly flow: SsoFlowService,
    private readonly environmentService: EnvironmentService,
  ) {}

  @Get(':providerId/login')
  async login(
    @Param('providerId') providerId: string,
    @Query('redirect') redirect: unknown,
    @AuthWorkspace() workspace: Workspace,
    @Res() res: FastifyReply,
  ) {
    try {
      const { authorizationUrl, stateCookie } = await this.flow.startLogin({
        providerId,
        workspace,
        redirect,
      });
      res.setCookie(SSO_STATE_COOKIE, stateCookie, {
        httpOnly: true,
        sameSite: 'lax',
        path: SSO_COOKIE_PATH,
        maxAge: SSO_STATE_TTL_SECONDS,
        secure: this.environmentService.isHttps(),
      });
      return res.redirect(authorizationUrl, 302);
    } catch (err) {
      return this.fail(res, err, providerId);
    }
  }

  @Get(':providerId/callback')
  async callback(
    @Param('providerId') providerId: string,
    @AuthWorkspace() workspace: Workspace,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
  ) {
    const stateCookie = req.cookies?.[SSO_STATE_COOKIE];
    // single use: the state cookie is cleared whatever the outcome
    this.clearStateCookie(res);

    try {
      const query = new URL(req.url, 'http://callback.invalid').searchParams;
      const { authToken, redirect } = await this.flow.completeLogin({
        providerId,
        workspace,
        query,
        stateCookie,
      });
      setAuthCookie(res, authToken, this.environmentService);
      return res.redirect(redirect, 302);
    } catch (err) {
      return this.fail(res, err, providerId);
    }
  }

  private clearStateCookie(res: FastifyReply) {
    res.clearCookie(SSO_STATE_COOKIE, {
      httpOnly: true,
      sameSite: 'lax',
      path: SSO_COOKIE_PATH,
      secure: this.environmentService.isHttps(),
    });
  }

  private fail(res: FastifyReply, err: unknown, providerId: string) {
    let code: SsoLoginError['code'] = SsoErrorCode.IDP_ERROR;
    if (err instanceof SsoLoginError) {
      code = err.code;
      this.logger.warn(
        `OIDC login via ${providerId} refused (${code}): ${err.message}`,
      );
      this.flow.logFailure(err, providerId);
    } else {
      this.logger.error(
        `OIDC login via ${providerId} failed: ${(err as Error)?.message}`,
        (err as Error)?.stack,
      );
    }
    return res.redirect(ssoErrorLocation(code), 302);
  }
}
