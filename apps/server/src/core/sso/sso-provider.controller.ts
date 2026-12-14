import {
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { RequireSessionAuth } from '../../common/decorators/require-session-auth.decorator';
import { UserRole } from '../../common/helpers/types/permission';
import {
  CreateSsoProviderDto,
  SsoProviderIdDto,
  UpdateSsoProviderDto,
} from './dto/sso-provider.dto';
import { SsoProviderService } from './services/sso-provider.service';

function assertAdmin(user: User) {
  if (user.role !== UserRole.OWNER && user.role !== UserRole.ADMIN) {
    throw new ForbiddenException();
  }
}

// SSO providers can only be managed from an interactive owner/admin session.
@RequireSessionAuth()
@UseGuards(JwtAuthGuard)
@Controller('sso/providers')
export class SsoProviderController {
  constructor(private readonly providerService: SsoProviderService) {}

  @HttpCode(HttpStatus.OK)
  @Post()
  async list(@AuthUser() user: User, @AuthWorkspace() workspace: Workspace) {
    assertAdmin(user);
    return this.providerService.list(workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('create')
  async create(
    @Body() dto: CreateSsoProviderDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    assertAdmin(user);
    return this.providerService.create(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('update')
  async update(
    @Body() dto: UpdateSsoProviderDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    assertAdmin(user);
    return this.providerService.update(dto, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('delete')
  async delete(
    @Body() dto: SsoProviderIdDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    assertAdmin(user);
    await this.providerService.delete(dto.providerId, workspace);
    return { success: true };
  }
}
