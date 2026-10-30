import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { UsersModule } from '../users/users.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtStrategy } from './jwt.strategy';
import { BRUTE_FORCE_STORE, bruteForceStoreFactory } from './brute-force.store';

@Module({
  imports: [
    UsersModule,
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.get('JWT_SECRET'),
        signOptions: {
          // access token 短有效(默认 12h);AuthService.signToken 会显式覆盖
          expiresIn: config.get('JWT_EXPIRES_IN') || '12h',
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    JwtStrategy,
    {
      // 登录防爆破存储:REDIS_ENABLED=true 走 Redis(多实例共享),缺省进程内存
      provide: BRUTE_FORCE_STORE,
      useFactory: bruteForceStoreFactory,
      inject: [ConfigService],
    },
  ],
  exports: [AuthService],
})
export class AuthModule {}
