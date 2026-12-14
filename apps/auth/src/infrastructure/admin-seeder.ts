import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AUTH_PORTS,
  type PasswordHasher,
  type UsersRepository,
} from '../domain/ports.js';

/**
 * Crea el primer administrador desde .env, solo si todavía no existe ninguno.
 * Sin esto no habría forma de dar el rol ADMIN a nadie.
 */
@Injectable()
export class AdminSeeder implements OnApplicationBootstrap {
  private readonly logger = new Logger(AdminSeeder.name);

  constructor(
    private readonly config: ConfigService,
    @Inject(AUTH_PORTS.USERS) private readonly users: UsersRepository,
    @Inject(AUTH_PORTS.HASHER) private readonly hasher: PasswordHasher,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if ((await this.users.countByRole('ADMIN')) > 0) {
      return;
    }
    const email = this.config.getOrThrow<string>('AUTH_BOOTSTRAP_ADMIN_EMAIL');
    if (await this.users.findByEmail(email)) {
      this.logger.warn({
        msg: 'El email del admin inicial ya existe con otro rol; no se crea admin',
        email,
      });
      return;
    }
    await this.users.create({
      email,
      fullName: 'Administrador',
      passwordHash: await this.hasher.hash(
        this.config.getOrThrow<string>('AUTH_BOOTSTRAP_ADMIN_PASSWORD'),
      ),
      role: 'ADMIN',
      // Lo crea el propio sistema con un email de configuración: nace verificado.
      emailVerifiedAt: new Date(),
    });
    this.logger.log({ msg: 'Administrador inicial creado', email });
  }
}
