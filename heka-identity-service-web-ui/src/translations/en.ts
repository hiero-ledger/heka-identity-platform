export default {
  Common: {
    titles: {
      logo: 'Heka Identity Service',
      copyLink: 'click this link to copy.',
      scanQR: 'Scan QR code with your mobile wallet or',
      schemas: 'Schemas',
      templates: 'Templates',
      loadingSchemas: 'Loading schemes ...',
      loadingTemplates: 'Loading templates ...',
      smthWentWrong: 'Something went wrong!',
      confirmation: 'Do you confirm the action?',
    },
    buttons: {
      back: 'Back',
      next: 'Next',
      skip: 'Skip',
      logo: 'Logo',
      background: 'Background color',
      esc: 'Esc',
      saveAsTemplate: 'Save as template',
      plus: 'Plus',
      save: 'Save',
      saveAs: 'Save as',
      selectAll: 'Select all',
      menu: 'Menu',
      yes: 'Yes',
      cancel: 'Cancel',
      create: 'Create',
      showText: 'Show text',
      hideText: 'Hide text',
      reload: 'Reload page',
    },
    imageAlts: {
      schemaLogo: 'Schema logo',
      issuerLogo: 'Issuer logo',
    },
    messages: {
      copyLink: 'Copied',
      notImplemented: 'Not implemented yet',
    },
    values: {
      yes: 'Yes',
      no: 'No',
    },
  },
  Home: {
    titles: {
      main: 'Welcome to Self-Sovereign Identity',
      description:
        'With Heka Identity Service you can safely manage your identity on your own terms',
    },
    buttons: {
      start: 'Get started',
      ageVerification: 'Age verification via mDL',
    },
  },
  Flow: {
    titles: {
      step: 'Step {{stepNumber}} of {{totalPreparationSteps}}',
      selectProtocol: 'Select protocol type',
      selectCredentialType: 'Select credential type',
      selectNetwork: 'Select network',
      selectDid: 'Select DID',
      selectSchema: 'Select schema',
      schemaRegistration: 'Registration of the schema',
      fillCredential: 'Issue new credential',
      credentialOffer: 'Credential offer',
      credentialSent: 'Credential Sent',
      requestFieldsVerification: 'Request fields verification',
      presentationRequest: 'Presentation Request',
      verificationRequest: 'Credential verification request',
      presentationReceived: 'Credential verified',
      presentationFailed: 'Verification failed',
      verify: 'Verify Credential',
      txCode: 'Enter this transaction code in your wallet:',
    },
    messages: {
      offerExpires: 'The offer expires {{time}}.',
      presentationRevoked: 'The credential has been revoked.',
      presentationExpired:
        'The verification request expired before the wallet responded.',
      presentationFailed:
        'The credential could not be verified, or the holder declined the request.',
    },
    buttons: {
      issue: 'Issue',
      issueMore: 'Issue more credential',
      request: 'Request',
      verifyMore: 'Verify more credential',
      startAgain: 'Start again',
      copyTxCode: 'Copy code',
    },
  },
  Connection: {
    titles: {
      existing: 'Send to an existing connection',
      selectConnection: 'Select connection',
      name: 'Connection name (optional)',
      nameHint:
        'Helps you find this connection later. Only you can see it; the holder does not.',
      unnamed: 'Unnamed connection ({{id}})',
      waitingOffer:
        'Credential offer sent. Waiting for the holder to accept it in their wallet.',
      waitingRequest:
        'Verification request sent. Waiting for the holder to respond in their wallet.',
    },
    buttons: {
      apply: 'Apply',
      send: 'Send',
      useQr: 'Use QR code instead',
    },
  },
  Profile: {
    titles: {
      main: 'Profile',
      name: 'Name',
      password: 'Password',
      issuer: 'Issuer',
      preparation: 'Wait for the user to prepare',
      firstSignIn:
        'You were redirected to this page since you signed in for the first time',
    },
    buttons: {
      submit: 'Save',
      changePassword: 'Change password',
    },
    validation: {
      issuerRequired: 'Issuer is required',
      issuerMaxLength: 'Maximum length is {{max}}',
    },
  },
  Demo: {
    titles: {
      main: 'Demo',
    },
  },
  AgeVerificationDemo: {
    titles: {
      main: 'Age Verification Demo',
    },
    ageCheck: {
      label: 'Verify age (18+)',
    },
    result: {
      verified: 'Age Verified',
      notVerified: 'Age Not Verified',
    },
    messages: {
      noMdlSchema:
        'This demo needs the "{{name}}" schema, which the demo account does not have.',
      schemasNotLoaded:
        'The demo schemas could not be loaded. Please try again later.',
    },
  },
  PresentationOptions: {
    titles: {
      chooseMethod: 'How would you like to present?',
      dcApi: 'Present with a digital wallet',
    },
    descriptions: {
      chooseMethod:
        'Present with the Digital Credentials API, or scan a QR code with mobile wallet.',
      dcApi:
        'Your browser will request the credential from a digital wallet — either on this device, or on your phone by scanning a QR code shown by the browser.',
    },
    buttons: {
      dcApi: 'Digital Credentials API',
      qr: 'Legacy QR code',
      present: 'Present credential',
      cancel: 'Cancel',
    },
    signer: {
      label: 'Request signer',
      default: 'Verifier default',
      did: 'Verifier DID',
      x509: 'X.509 · {{prefix}} · {{label}}',
      defaultTag: '(default)',
      expiredTag: '(expired)',
      noneProvisioned:
        'The default request signer is an X.509 signer, but none is provisioned for this verifier. Provision one (POST /x509/signers) or choose the verifier DID.',
    },
    errors: {
      refused:
        'The verifier could not create the presentation request. Check the selected request signer — it may be missing or expired — and try again.',
      failed:
        'Could not get a credential via the Digital Credentials API. Make sure a compatible wallet is installed, then try again.',
      cancelled: 'Presentation cancelled. No credential was shared.',
      unsupported:
        'This browser cannot present credentials with the Digital Credentials API. Try the QR code option instead.',
    },
  },
  Present: {
    titles: {
      main: 'Present a credential',
      invalid: 'This presentation link is not valid',
      verifier: 'Verifier (client_id)',
      requestHost: 'Request hosted at',
    },
    messages: {
      done: 'Your wallet has answered the verifier.',
      notVouched:
        "Heka only passes this request on to your wallet and doesn't vouch for the verifier.",
      tooLongForQR: 'This request is too long for a QR code:',
    },
    errors: {
      missing:
        'The link must name the verifier (client_id) and the address of its request (request_uri).',
      requestUri: 'The request must be fetched from an https address.',
      method: 'request_uri_method must be get or post.',
    },
  },
  WebWallet: {
    buttons: {
      open: 'Open in Heka Web Wallet',
    },
    messages: {
      failed: 'The Heka Web Wallet could not complete the request.',
      noAnswer: 'No answer from the Heka Web Wallet; reload the page.',
    },
  },
  IssueCredential: {
    titles: {
      main: 'Issue credential',
      mainMobile: 'Issue',
      advancedIssue: 'Advanced issue',
      newTemplate: 'New issuance template',
      editTemplate: 'Edit issuance template',
      description: {
        templateName: 'Template: {{name}}',
        schemaName: 'Schema: {{name}}',
        target:
          'Protocol: {{protocol}}; Credential type: {{credentialFormat}}; Network: {{network}}',
        did: 'DID: {{did}}',
      },
    },
    buttons: {
      register: 'Register',
    },
    menuItemNames: {
      templates: 'Templates',
      schemas: 'Schemas',
      credentialDefinitions: 'Credential definitions',
      dids: 'DIDs',
      issuedCredentials: 'Issued credentials',
      advancedIssue: 'Advanced issue',
    },
    errors: {
      BadContext: 'Credential issuance context is invalid',
    },
    issuedCredentials: {
      title: 'Issued credentials',
      loading: 'Loading issued credentials',
      empty: 'No issued credentials yet',
      emptyDescription:
        'Credentials appear here once the holder has accepted them.',
      loadError: 'Could not load the issued credentials.',
      retry: 'Retry',
      columns: {
        schema: 'Schema',
        protocol: 'Protocol',
        format: 'Format',
        issued: 'Issued',
        status: 'Status',
      },
      protocols: {
        didcomm: 'DIDComm',
        oid4vc: 'OpenID4VC',
      },
      status: {
        active: 'Active',
        revoked: 'Revoked',
        notRevocable: 'Not revocable',
        unknown: 'Status unknown',
      },
      details: {
        schema: 'Schema',
        protocol: 'Protocol',
        format: 'Format',
        issued: 'Issued',
        status: 'Status',
        issuerDid: 'Issuer DID',
        credentialDefinitionId: 'Credential definition ID',
        credentialConfigurations: 'Credential configuration(s)',
        recordId: 'Record ID',
      },
      buttons: {
        revoke: 'Revoke',
      },
      confirmation: {
        text: 'Revoke this credential?',
        details: 'Revocation cannot be undone.',
        accept: 'Revoke',
        cancel: 'Cancel',
      },
      messages: {
        revoked: 'Credential revoked',
        alreadyRevoked: 'The credential was already revoked',
      },
    },
    schema: {
      create: 'Create schema',
      registered: 'Registered {{count}} times',
      notRegistered: 'Not registered',
      noSchemas: 'There are no active schemes',
      noHiddenSchemas: 'There are no hidden schemes',
      noSchemasDescription: 'Use this button below to create a new schema.',
      noSchemasButtonTitle: 'Create schema',
      issuedBy: 'Issued by {{issuerName}}',
      hidden: 'Schema was hidden successfully',
      activated: 'Schema was activated successfully',
      filters: {
        active: 'Active',
        hidden: 'Hidden',
      },
      actions: {
        edit: 'Edit',
        register: 'Register',
      },
      hints: {
        manage: 'Actions with schema',
        hide: 'Hide schema',
        show: 'Show schema',
        move: 'Move schema',
        registrations: 'View schema registrations',
        register: 'Register schema',
      },
      registrationList: {
        title: 'Registrations',
        empty: 'The schema is not registered',
        loading: 'Loading ...',
      },
      registrationDetails: {
        title: 'Registration',
        protocol: 'Protocol type',
        credentialFormat: 'Credential format',
        network: 'Network',
        did: 'DID',
        buttons: {
          submit: 'Register',
        },
        messages: {
          success: 'Schema was registered successfully',
        },
      },
    },
  },
  VerifyCredential: {
    titles: {
      main: 'Verify credential',
      newTemplate: 'New verification template',
      editTemplate: 'Edit verification template',
      mainMobile: 'Verify',
      advancedVerification: 'Advanced verification',
      description: {
        templateName: 'Template: {{name}}',
        schemaName: 'Schema: {{name}}',
        target: 'Protocol: {{protocol}}; Credential type: {{credentialFormat}}',
      },
    },
    warnings: {
      schemaIsNotRegistered:
        'The schema is not yet registered. For verification, please register it first in the "Issue credential.Schemas" section.',
    },
    errors: {
      BadContext: 'Credential verification context is invalid',
    },
    menuItemNames: {
      templates: 'Templates',
      advancedVerification: 'Advanced verification',
    },
  },
  Contributor: {
    titles: {
      main: 'Contributor Hub',
      unlink: 'Unlink your GitHub account?',
    },
    descriptions: {
      receiveCredential:
        'Request an offer, then scan its QR code with your mobile wallet or open it in the Heka Web Wallet.',
    },
    buttons: {
      requestOffer: 'Request credential offer',
      requestNewOffer: 'Request a new offer',
      checkAgain: 'Check again',
      unlink: 'Unlink GitHub account',
      retry: 'Try again',
    },
    messages: {
      credentialReceived: 'Your wallet has received the credential.',
      offerExpired: 'This offer has expired.',
      offerFailed: 'The wallet could not receive the credential.',
      offerUnchecked: "The offer's state could not be checked.",
      unlinkDetails:
        'Credentials already issued to you stay valid until they expire. You can link a GitHub account again afterwards.',
      statusFailed: 'Your onboarding status could not be loaded.',
    },
  },
  SignIn: {
    titles: {
      main: 'Sign in',
      providerNote:
        'You will be redirected to the identity provider to sign in or create an account.',
    },
    buttons: {
      signIn: 'Sign in',
      signOut: 'Sign out',
      createAccount: 'Create account',
    },
  },
  CreateSchema: {
    titles: {
      main: 'Create schema',
      schemaName: 'Schema name',
      credentialField: 'Credential field',
      newCredentialField: 'New credential field',
      addCredential: 'Add credential field',
      deleteCredential: 'Delete credential field',
      dndCredential: 'Change credential field position',
    },
    texts: {
      noCredentialFields: 'No credential fields',
      credentialFieldsRequired: 'Credential fields are required',
      credentialFieldsShouldBeUnique: 'Credential fields names must be unique',
    },
    validation: {
      nameRequired: 'Schema name is required',
      nameMaxLength:
        'Schema name length must be less than or equal to {{max}} characters long',
      fieldRequired: 'Credential field is required',
      fieldMaxLength:
        'Credential field length must be less than or equal to {{max}} characters long',
      fieldPattern:
        'Credential field must contain only latin chars, digits, parentheses, underscores and dashes',
    },
    buttons: {
      submit: 'Create',
    },
    messages: {
      success: 'Schema was created successfully',
    },
  },
  SchemaEditView: {
    buttons: {
      submit: 'Save',
    },
    messages: {
      success: 'Schema was saved successfully',
    },
  },
  SchemaRegistration: {
    titles: {
      main: 'Schema {{schemaName}} is not registered in this network',
      protocolType: 'Protocol type',
      credentialFormat: 'Credential format',
      network: 'Network',
      did: 'DID',
      schemaName: 'Schema',
    },
  },
  Template: {
    titles: {
      main: 'Save as template',
      templateName: 'Template name',
      noTemplates: 'There are no templates',
      noTemplatesDescription:
        'Use advanced {{templateType}} to create a new one.',
    },
    buttons: {
      create: 'Create template',
      submit: 'Save',
      edit: 'Edit',
      delete: 'Delete',
      cancelConfirm: 'No, cancel',
      deleteConfirm: 'Yes, delete it',
    },
    messages: {
      createSuccess: 'Template {{name}} was created successfully',
      updateSuccess: 'Template {{name}} was saved successfully',
      deleted: 'Template was deleted',
    },
    hints: {
      manage: 'Actions',
      move: 'Move template',
    },
    details: {
      issuance:
        'Schema: {{schema.name}}\r\nProtocol: {{protocol}}\r\nCredential type: {{credentialFormat}}\r\nNetwork: {{network}}\r\nDID: {{did}}',
      verification:
        'Schema: {{schema.name}}\r\nProtocol: {{protocol}}\r\nCredential type: {{credentialFormat}}',
    },
    warnings: {
      verification: {
        schemaIsNotRegistered:
          'The schema is not yet registered. For create verification template, please register it first in the "Issue credential.Schemas" section.',
      },
    },
    confirmation: {
      deleteTemplate: 'This template will be deleted. Continue?',
    },
  },
  IssueFromTemplate: {
    titles: {
      description: {
        templateName: 'Template: {{name}}',
        schemaName: 'Schema: {{name}}',
        target:
          'Protocol: {{protocol}}; Credential type: {{credentialFormat}}; Network: {{network}}',
        did: 'DID: {{did}}',
      },
    },
    messages: {
      success: 'Template was updated successfully',
    },
  },
  VerificationFromTemplate: {
    titles: {
      description: {
        templateName: 'Template: {{name}}',
        schemaName: 'Schema: {{name}}',
        target: 'Protocol: {{protocol}}; Credential type: {{credentialFormat}}',
      },
    },
    messages: {
      success: 'Template was updated successfully',
    },
  },
};
