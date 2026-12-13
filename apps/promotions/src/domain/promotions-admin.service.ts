import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  rpcFail,
  rpcOk,
  type Actor,
  type CreatePromotionRequest,
  type GetPromotionRequest,
  type ListPromotionsRequest,
  type Page,
  type Promotion,
  type RpcResult,
  type SetPromotionActiveRequest,
  type UpdatePromotionRequest,
} from '@bookstore/contracts';
import {
  PROMOTIONS_PORTS,
  type PromotionsRepository,
  type SaveOutcome,
} from './ports.js';

const onlyAdmin = (actor: Actor): RpcResult<never> | null =>
  actor.role === 'ADMIN'
    ? null
    : rpcFail('FORBIDDEN', 'Solo un administrador gestiona promociones');

const fromSave = (outcome: SaveOutcome<Promotion>): RpcResult<Promotion> => {
  switch (outcome.kind) {
    case 'ok':
      return rpcOk(outcome.value);
    case 'not-found':
      return rpcFail('NOT_FOUND', 'Promoción no encontrada');
    case 'code-taken':
      return rpcFail('CONFLICT', 'Ya existe una promoción con ese código');
    case 'version-conflict':
      return rpcFail(
        'CONFLICT',
        'Otra persona la modificó mientras tanto; vuelve a cargarla',
      );
  }
};

/** Alta, edición y consulta de promociones (solo ADMIN, comprobado también aquí). */
@Injectable()
export class PromotionsAdminService {
  private readonly logger = new Logger(PromotionsAdminService.name);

  constructor(
    @Inject(PROMOTIONS_PORTS.REPOSITORY)
    private readonly repository: PromotionsRepository,
  ) {}

  async create(req: CreatePromotionRequest): Promise<RpcResult<Promotion>> {
    const denied = onlyAdmin(req.actor);
    if (denied) return denied;
    const result = fromSave(await this.repository.create(req.definition));
    if (result.ok) {
      this.logger.log({
        msg: 'Promoción creada',
        promotionId: result.data.id,
        actorId: req.actor.id,
      });
    }
    return result;
  }

  async update(req: UpdatePromotionRequest): Promise<RpcResult<Promotion>> {
    const denied = onlyAdmin(req.actor);
    if (denied) return denied;
    return fromSave(
      await this.repository.update(req.id, req.version, req.definition),
    );
  }

  async setActive(
    req: SetPromotionActiveRequest,
  ): Promise<RpcResult<Promotion>> {
    const denied = onlyAdmin(req.actor);
    if (denied) return denied;
    const promotion = await this.repository.setActive(req.id, req.active);
    return promotion
      ? rpcOk(promotion)
      : rpcFail('NOT_FOUND', 'Promoción no encontrada');
  }

  async get(req: GetPromotionRequest): Promise<RpcResult<Promotion>> {
    const denied = onlyAdmin(req.actor);
    if (denied) return denied;
    const promotion = await this.repository.get(req.id);
    return promotion
      ? rpcOk(promotion)
      : rpcFail('NOT_FOUND', 'Promoción no encontrada');
  }

  async list(req: ListPromotionsRequest): Promise<RpcResult<Page<Promotion>>> {
    const denied = onlyAdmin(req.actor);
    if (denied) return denied;
    const { items, total } = await this.repository.list(req);
    return rpcOk({ items, total, page: req.page, pageSize: req.pageSize });
  }
}
