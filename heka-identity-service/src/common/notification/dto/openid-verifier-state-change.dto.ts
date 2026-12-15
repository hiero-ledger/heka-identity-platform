import type { OpenId4VcVerificationSessionState } from '@credo-ts/openid4vc'

import { OpenId4VcVerificationSessionStateChangedEvent, OpenId4VcVerifierEvents } from '@credo-ts/openid4vc'

import { OpenId4VcVerificationSessionRecordDto } from 'openid4vc/verification-sessions/dto'

/**
 * The session as the GET routes show it, without the presentation: every user of the wallet gets the notification,
 * and the shared attributes and presented credentials need a read of the verified response. Clients GET the session
 * for the presentation.
 */
export type VerificationSessionNotificationView = Omit<
  OpenId4VcVerificationSessionRecordDto,
  'authorizationResponsePayload' | 'sharedAttributes' | 'presentedCredentials'
>

export class OpenidVerifierStateChangeDto {
  public type: OpenId4VcVerifierEvents
  public verificationSession: VerificationSessionNotificationView
  public previousState: OpenId4VcVerificationSessionState | null

  public constructor(event: OpenId4VcVerificationSessionStateChangedEvent) {
    const { verificationSession, previousState } = event.payload
    const {
      authorizationResponsePayload: _authorizationResponsePayload,
      sharedAttributes: _sharedAttributes,
      presentedCredentials: _presentedCredentials,
      ...session
    } = OpenId4VcVerificationSessionRecordDto.fromOpenId4VcVerificationSessionRecord(verificationSession)
    this.type = event.type
    this.verificationSession = session
    this.previousState = previousState
  }
}
