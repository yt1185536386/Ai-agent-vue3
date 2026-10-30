import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import { SafeUser, UsersService } from '../users/users.service';
import { LoginDto, RegisterDto } from './auth.controller';
import { BRUTE_FORCE_STORE, bruteForceStoreFactory } from './brute-force.store';
import type { BruteForceStore } from './brute-force.store';

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
    @Inject(BRUTE_FORCE_STORE)
    private readonly bruteForce: BruteForceStore,
  ) {}

  // ---------- 登录防爆破(存储可插拔:内存/Redis,见 brute-force.store.ts) ----------
  /** 同一 username|ip 连续失败达上限后锁定一段时间 */
  private readonly LOGIN_MAX_FAILS = 5;
  private readonly LOGIN_LOCK_MS = 15 * 60_000;

  private loginKey(username: string, clientIp: string) {
    return `${username}|${clientIp || 'unknown'}`;
  }

  private async assertNotLocked(key: string): Promise<void> {
    const rec = await this.bruteForce.getRecord(key);
    if (rec && rec.lockedUntil > Date.now()) {
      const minutes = Math.ceil((rec.lockedUntil - Date.now()) / 60_000);
      throw new UnauthorizedException(
        `失败次数过多,账号已临时锁定,请 ${minutes} 分钟后再试`,
      );
    }
  }

  private async recordLoginFail(key: string): Promise<void> {
    await this.bruteForce.recordFail(key, this.LOGIN_MAX_FAILS, this.LOGIN_LOCK_MS);
  }

  async register(dto: RegisterDto) {
    const user = await this.usersService.create(dto.username, dto.password, {
      email: dto.email,
      displayName: dto.displayName ?? dto.username,
    });
    const access_token = this.signToken(user);
    const refresh_token = this.signRefreshToken(user);
    return { access_token, refresh_token, user };
  }

  async login(dto: LoginDto, clientIp = '') {
    const key = this.loginKey(dto.username, clientIp);
    await this.assertNotLocked(key);
    const user = await this.usersService.findByUsername(dto.username);
    if (!user) {
      await this.recordLoginFail(key);
      throw new UnauthorizedException('用户名或密码错误');
    }
    if (user.status === 0) {
      throw new UnauthorizedException('账号已被禁用');
    }
    const valid = await this.usersService.validatePassword(user, dto.password);
    if (!valid) {
      await this.recordLoginFail(key);
      throw new UnauthorizedException('用户名或密码错误');
    }
    await this.bruteForce.clear(key);
    await this.usersService.updateLastLogin(user.id);
    const safe = this.usersService.toSafe(user);
    const access_token = this.signToken(safe);
    const refresh_token = this.signRefreshToken(safe);
    return { access_token, refresh_token, user: safe };
  }

  /**
   * 用 refresh token 换发新 access token(滑动续期:同时换发新 refresh token)。
   * 校验点:type claim 必须是 refresh、用户存在且未禁用、签发时间不早于
   * 最近改密时间(改密后旧 refresh token 与旧 access token 同样立即失效)。
   */
  async refresh(refreshToken: string) {
    let payload: { sub?: string; iat?: number; type?: string };
    try {
      payload = await this.jwtService.verifyAsync(refreshToken, {
        secret: this.config.get('JWT_SECRET'),
      });
    } catch {
      throw new UnauthorizedException('refresh token 无效或已过期,请重新登录');
    }
    if (payload.type !== 'refresh' || !payload.sub) {
      throw new UnauthorizedException('凭证类型错误,请使用 refresh token');
    }
    const user = await this.usersService.findById(payload.sub);
    if (!user) {
      throw new UnauthorizedException('用户不存在');
    }
    if (user.status !== 1) {
      throw new UnauthorizedException('账号已被禁用');
    }
    if (
      payload.iat &&
      user.passwordChangedAt &&
      payload.iat * 1000 < user.passwordChangedAt.getTime()
    ) {
      throw new UnauthorizedException('密码已修改,请重新登录');
    }
    const safe = this.usersService.toSafe(user);
    return {
      access_token: this.signToken(safe),
      refresh_token: this.signRefreshToken(safe),
      user: safe,
    };
  }

  async me(userId: string) {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new UnauthorizedException('用户不存在');
    }
    return this.usersService.toSafe(user);
  }

  private signToken(user: SafeUser): string {
    return this.jwtService.sign(
      {
        sub: user.id,
        username: user.username,
        // type 区分 access/refresh,验签侧拒绝拿 refresh token 当 access token 用
        type: 'access',
        // jti:token 唯一标识,为后续吊销(黑名单/登出)预留
        jti: randomUUID(),
      },
      {
        secret: this.config.get('JWT_SECRET'),
        // access token 短有效(默认 12h),长期会话靠 /auth/refresh 滑动续期
        expiresIn: this.config.get('JWT_EXPIRES_IN') || '12h',
      },
    );
  }

  private signRefreshToken(user: SafeUser): string {
    return this.jwtService.sign(
      {
        sub: user.id,
        username: user.username,
        type: 'refresh',
        jti: randomUUID(),
      },
      {
        secret: this.config.get('JWT_SECRET'),
        expiresIn: this.config.get('JWT_REFRESH_EXPIRES_IN') || '30d',
      },
    );
  }
}
