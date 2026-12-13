import { Inject, Injectable } from '@nestjs/common';
import {
  MAX_ADDRESSES,
  rpcFail,
  rpcOk,
  type Actor,
  type Address,
  type DeleteAddressRequest,
  type RpcResult,
  type SaveAddressRequest,
} from '@bookstore/contracts';
import { ORDERS_PORTS, type OrdersRepository } from './ports.js';

/**
 * Libreta de direcciones del cliente. Cada quien solo ve y toca las suyas:
 * una dirección ajena responde igual que una inexistente.
 */
@Injectable()
export class AddressesService {
  constructor(
    @Inject(ORDERS_PORTS.REPOSITORY) private readonly orders: OrdersRepository,
  ) {}

  async list(actor: Actor): Promise<RpcResult<Address[]>> {
    return rpcOk(await this.orders.listAddresses(actor.id));
  }

  async save(req: SaveAddressRequest): Promise<RpcResult<Address>> {
    const outcome = await this.orders.saveAddress(
      req.actor.id,
      req.id,
      req.address,
      MAX_ADDRESSES,
    );
    switch (outcome.kind) {
      case 'saved':
        return rpcOk(outcome.address);
      case 'not-found':
        return rpcFail('NOT_FOUND', 'Dirección no encontrada');
      case 'too-many':
        return rpcFail(
          'CONFLICT',
          `Puedes guardar como máximo ${MAX_ADDRESSES} direcciones`,
        );
    }
  }

  /** Borrarla no afecta pedidos hechos: cada pedido guarda su propia copia. */
  async delete(req: DeleteAddressRequest): Promise<RpcResult<{ id: string }>> {
    const deleted = await this.orders.deleteAddress(req.actor.id, req.id);
    return deleted
      ? rpcOk({ id: req.id })
      : rpcFail('NOT_FOUND', 'Dirección no encontrada');
  }
}
