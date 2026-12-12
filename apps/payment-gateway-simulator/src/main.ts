import { bootstrapInternalService } from '@bookstore/common';
import { SimulatorModule } from './simulator.module.js';

await bootstrapInternalService(SimulatorModule, 'SIMULATOR_PORT');
