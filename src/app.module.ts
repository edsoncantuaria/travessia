import { Module } from "@nestjs/common";
import { AuthService } from "./auth/auth.service.js";
import { AuthGuard } from "./auth/auth.guard.js";
import { ApiController } from "./api/api.controller.js";
import { PanelController } from "./panel/panel.controller.js";
import { MigrationService } from "./migration/migration.service.js";

@Module({
  imports: [],
  controllers: [ApiController, PanelController],
  providers: [AuthService, AuthGuard, MigrationService],
})
export class AppModule {}
