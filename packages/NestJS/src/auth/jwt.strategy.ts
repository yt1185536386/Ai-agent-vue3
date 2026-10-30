import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(config: ConfigService) {
    // 空密钥不兜底放行:空串密钥签发的 token 任何人都能伪造,直接拒绝启动
    const secret = config.get<string>('JWT_SECRET');
    if (!secret) {
      throw new Error('JWT_SECRET 未配置,拒绝启动(空密钥签发的 token 可伪造)');
    }
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: secret,
    });
  }

  validate(payload: { sub: string; username: string; iat?: number; type?: string }) {
    // refresh token(type=refresh)只能用于 /auth/refresh 换新,不能访问业务接口;
    // 无 type 的旧 token(7d 有效期内)放行,自然过期后消失
    if (payload.type && payload.type !== 'access') {
      throw new UnauthorizedException('凭证类型错误,请使用 access token');
    }
    // iat(签发时间,秒)透传给 PermissionGuard:改密后拒绝早于 passwordChangedAt 的旧 token
    return { userId: payload.sub, username: payload.username, iat: payload.iat };
  }
}
