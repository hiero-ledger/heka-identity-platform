import { EntityManager, MikroORM } from '@mikro-orm/core'

// @CreateRequestContext checks `orm instanceof MikroORM` and forks its EntityManager per call
export const makeOrm = (): MikroORM => {
  const em = Object.assign(Object.create(EntityManager.prototype) as EntityManager, { name: 'default' })
  Object.assign(em, { fork: () => em })
  return Object.assign(Object.create(MikroORM.prototype) as MikroORM, { em })
}
