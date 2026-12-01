export type ContributorVerificationStatus =
  | 'GitHubConnected'
  | 'GpgVerified'
  | 'NotConnected';

export interface ContributorBinding {
  githubAccountId: string;
  githubUsername: string;
  walletId: string;
  gpgFingerprint?: string;
  verifiedAt?: string;
  linkedAt: string;
  updatedAt: string;
}

export interface ContributorAuditEvent {
  id: string;
  eventType:
    | 'ChallengeRequested'
    | 'ProofAccepted'
    | 'ProofRejected'
    | 'BindingUpdated'
    | 'BindingRemoved';
  githubAccountId?: string;
  githubUsername?: string;
  walletId?: string;
  gpgFingerprint?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

/** `GET /v2/contributor-onboarding/status` */
export interface ContributorOnboardingStatus {
  binding?: ContributorBinding;
  verificationStatus: ContributorVerificationStatus;
  auditEvents: ContributorAuditEvent[];
}

/** `POST /v2/contributor-onboarding/github/link/start` */
export interface GithubLinkStartResult {
  authorizationUrl: string;
}

/** `POST /v2/contributor-onboarding/github/link/callback` */
export interface CompleteGithubLinkResult {
  linked: true;
  githubUsername: string;
}

/** `POST /v2/gpg-challenge/request` */
export interface ContributorGpgChallenge {
  challengeId: string;
  nonce: string;
  expiresAt: string;
  githubUsername: string;
  githubAccountId: string;
}

/** `POST /v2/gpg-challenge/verify` */
export interface VerifyContributorGpgChallengeResult {
  verified: boolean;
  message: string;
  gpgFingerprint?: string;
}

/** `POST /v2/contributor-credential/offer` */
export interface ContributorCredentialOffer {
  /** `openid-credential-offer://` URI */
  credentialOffer: string;
  /** Pre-authorized code transaction code, entered in the wallet; it is not part of the offer */
  txCode: string;
  /** ISO date-time after which the offer can no longer be redeemed */
  expiresAt: string;
  /** Identifies the offer to `GET /v2/contributor-credential/offer/:issuanceSessionId` */
  issuanceSessionId: string;
}

/** Credo's `OpenId4VcIssuanceSessionState` */
export type ContributorCredentialOfferSessionState =
  | 'OfferCreated'
  | 'OfferUriRetrieved'
  | 'AuthorizationInitiated'
  | 'AuthorizationGranted'
  | 'AccessTokenRequested'
  | 'AccessTokenCreated'
  | 'CredentialRequestReceived'
  | 'CredentialsPartiallyIssued'
  | 'Completed'
  | 'Error';

/** `GET /v2/contributor-credential/offer/:issuanceSessionId` */
export interface ContributorCredentialOfferState {
  state: ContributorCredentialOfferSessionState;
  expiresAt: string;
}

/** The onboarding wizard's steps, in order */
export enum OnboardingStep {
  LinkGithub,
  RequestChallenge,
  Sign,
  ReceiveCredential,
}

export interface ContributorSchema {
  currentStep: OnboardingStep;
  completedSteps: OnboardingStep[];
  githubLinked: boolean;
  githubUsername: string | null;
  githubAccountId: string | null;
  /** The active GPG challenge, from the Sign step onwards */
  activeChallenge: ContributorGpgChallenge | null;
  verificationResult: VerifyContributorGpgChallengeResult | null;
  /** The user's binding, as the last status returned it */
  binding: ContributorBinding | null;
  isLoading: boolean;
  /** Error of the most recent failed action, until the next user action */
  error: string | null;
}
