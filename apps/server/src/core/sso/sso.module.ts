import { Module } from '@nestjs/common';
import { WorkspaceModule } from '../workspace/workspace.module';
import { GroupModule } from '../group/group.module';
import { SsoOidcController } from './sso-oidc.controller';
import { SsoProviderController } from './sso-provider.controller';
import { SsoProviderRepo } from './repos/sso-provider.repo';
import { SsoAccountRepo } from './repos/sso-account.repo';
import { SsoGroupSyncRepo } from './repos/sso-group-sync.repo';
import { OidcClientService } from './services/oidc-client.service';
import { SsoProviderService } from './services/sso-provider.service';
import { SsoLoginService } from './services/sso-login.service';
import { SsoFlowService } from './services/sso-flow.service';
import { SsoGroupSync } from './services/sso-group-sync.service';

/** Gevekom B11: OIDC login (clean-room, no EE code). */
@Module({
  imports: [WorkspaceModule, GroupModule],
  controllers: [SsoOidcController, SsoProviderController],
  providers: [
    SsoProviderRepo,
    SsoAccountRepo,
    SsoGroupSyncRepo,
    OidcClientService,
    SsoProviderService,
    SsoLoginService,
    SsoFlowService,
    SsoGroupSync,
  ],
})
export class SsoModule {}
