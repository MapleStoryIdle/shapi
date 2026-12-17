import { logger } from '@/ui/logger'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { listSkills, readSkill, type ListSkillsRequest, type ListSkillsResponse, type ReadSkillRequest, type ReadSkillResponse } from '../skills'
import { getErrorMessage, rpcError } from '../rpcResponses'

export function registerSkillsHandlers(rpcHandlerManager: RpcHandlerManager, workingDirectory: string): void {
    rpcHandlerManager.registerHandler<ListSkillsRequest, ListSkillsResponse>(RPC_METHODS.ListSkills, async (request) => {
        logger.debug('List skills request')

        try {
            const skills = await listSkills(workingDirectory, { flavor: request.flavor })
            return { success: true, skills }
        } catch (error) {
            logger.debug('Failed to list skills:', error)
            return rpcError(getErrorMessage(error, 'Failed to list skills'))
        }
    })

    rpcHandlerManager.registerHandler<ReadSkillRequest, ReadSkillResponse>(RPC_METHODS.ReadSkill, async (request) => {
        logger.debug('Read skill request')

        try {
            return await readSkill(request.name ?? '', workingDirectory, { flavor: request.flavor })
        } catch (error) {
            logger.debug('Failed to read skill:', error)
            return rpcError(getErrorMessage(error, 'Failed to read skill'))
        }
    })
}
