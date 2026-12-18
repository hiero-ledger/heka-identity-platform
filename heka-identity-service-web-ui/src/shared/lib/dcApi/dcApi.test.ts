import {
  choice,
  DcApiProtocolIdentifier,
  getDcApiRequestSigner,
  isDcApiSupported,
} from './index';

describe('isDcApiSupported', () => {
  const originalCredentials = Object.getOwnPropertyDescriptor(
    global.navigator,
    'credentials',
  );

  const setCredentials = () => {
    Object.defineProperty(global.navigator, 'credentials', {
      value: { get: () => undefined },
      configurable: true,
      writable: true,
    });
  };

  const setDigitalCredential = (value: unknown) => {
    (global.window as unknown as Record<string, unknown>).DigitalCredential =
      value;
  };

  const clearDigitalCredential = () => {
    delete (global.window as unknown as Record<string, unknown>)
      .DigitalCredential;
  };

  afterEach(() => {
    clearDigitalCredential();
    if (originalCredentials) {
      Object.defineProperty(
        global.navigator,
        'credentials',
        originalCredentials,
      );
    } else {
      delete (global.navigator as unknown as Record<string, unknown>)
        .credentials;
    }
  });

  it('returns false when the DigitalCredential interface is absent', () => {
    setCredentials();
    clearDigitalCredential();
    expect(isDcApiSupported()).toBe(false);
  });

  it('assumes allowed when userAgentAllowsProtocol is unavailable (older Chrome)', () => {
    setCredentials();
    setDigitalCredential({}); // interface present, no protocol predicate
    expect(isDcApiSupported()).toBe(true);
  });

  it('honours userAgentAllowsProtocol for the configured protocol id', () => {
    setCredentials();
    const userAgentAllowsProtocol = jest.fn().mockReturnValue(true);
    setDigitalCredential({ userAgentAllowsProtocol });
    expect(isDcApiSupported()).toBe(true);
    expect(userAgentAllowsProtocol).toHaveBeenCalledWith(
      DcApiProtocolIdentifier.OpenId4VpV1Unsigned,
    );
  });

  it('returns false when the browser cannot route our protocol id', () => {
    setCredentials();
    setDigitalCredential({ userAgentAllowsProtocol: () => false });
    expect(isDcApiSupported()).toBe(false);
  });
});

// REACT_APP_DC_API_SIGNER / REACT_APP_X509_CLIENT_ID_PREFIX are unset under test, so the build-time
// default is the DID.
describe('getDcApiRequestSigner', () => {
  it('defaults to the verifier DID when no selection is passed', () => {
    expect(getDcApiRequestSigner('did:key:z6Mk123')).toEqual({
      method: 'did',
      did: 'did:key:z6Mk123',
    });
  });

  it('returns the verifier DID for an explicit did selection', () => {
    expect(getDcApiRequestSigner('did:key:z6Mk123', { method: 'did' })).toEqual(
      {
        method: 'did',
        did: 'did:key:z6Mk123',
      },
    );
  });

  it('returns an x5c signer carrying clientIdPrefix and certificateId', () => {
    expect(
      getDcApiRequestSigner('did:key:z6Mk123', {
        method: 'x5c',
        clientIdPrefix: 'x509_hash',
        certificateId: 'cert-1',
      }),
    ).toEqual({
      method: 'x5c',
      clientIdPrefix: 'x509_hash',
      certificateId: 'cert-1',
    });
  });

  it('omits certificateId from the x5c signer when the selection has none', () => {
    const signer = getDcApiRequestSigner('did:key:z6Mk123', {
      method: 'x5c',
      clientIdPrefix: 'x509_san_dns',
    });

    expect(signer).toEqual({ method: 'x5c', clientIdPrefix: 'x509_san_dns' });
    expect('certificateId' in signer).toBe(false);
  });
});

describe('choice', () => {
  test.each([undefined, '', '   ', 'did', ' DID '])(
    'keeps the default for %p',
    (value) => {
      expect(choice('SETTING', value, 'did', 'x5c')).toBe('did');
    },
  );

  test.each(['x5c', 'X5C', ' x5c '])(
    'takes the other value for %p',
    (value) => {
      expect(choice('SETTING', value, 'did', 'x5c')).toBe('x5c');
    },
  );

  test.each(['x509', 'did:key', 'true', 'x509_hash'])(
    'rejects %p, naming the variable',
    (value) => {
      expect(() =>
        choice('REACT_APP_DC_API_SIGNER', value, 'did', 'x5c'),
      ).toThrow(
        `REACT_APP_DC_API_SIGNER must be "did" or "x5c", got "${value}"`,
      );
    },
  );
});

describe('the build-time default request signer', () => {
  const NAMES = [
    'REACT_APP_DC_API_SIGNER',
    'REACT_APP_X509_CLIENT_ID_PREFIX',
    'DC_API_SIGNER',
    'X509_CLIENT_ID_PREFIX',
  ];
  const original = Object.fromEntries(
    NAMES.map((name) => [name, process.env[name]]),
  );

  beforeEach(() => {
    jest.resetModules();
  });

  afterEach(() => {
    for (const name of NAMES) {
      if (original[name] === undefined) delete process.env[name];
      else process.env[name] = original[name];
    }
    jest.resetModules();
  });

  const load = () => jest.requireActual<typeof import('./index')>('./index');

  test('is the verifier DID when REACT_APP_DC_API_SIGNER is unset', () => {
    delete process.env.REACT_APP_DC_API_SIGNER;
    const dcApi = load();

    expect(dcApi.isEnvDefaultSignerX5c()).toBe(false);
    expect(dcApi.getDcApiRequestSigner('did:key:z6Mk123')).toEqual({
      method: 'did',
      did: 'did:key:z6Mk123',
    });
  });

  test('is the X.509 signer of REACT_APP_X509_CLIENT_ID_PREFIX, x509_hash by default', () => {
    process.env.REACT_APP_DC_API_SIGNER = 'x5c';
    expect(load().getDcApiRequestSigner('did:key:z6Mk123')).toEqual({
      method: 'x5c',
      clientIdPrefix: 'x509_hash',
    });

    jest.resetModules();
    process.env.REACT_APP_X509_CLIENT_ID_PREFIX = 'x509_san_dns';
    const dcApi = load();
    expect(dcApi.isEnvDefaultSignerX5c()).toBe(true);
    expect(dcApi.getDcApiRequestSigner('did:key:z6Mk123')).toEqual({
      method: 'x5c',
      clientIdPrefix: 'x509_san_dns',
    });
  });

  test('the names without REACT_APP_ are not read: a Docker build could not set them', () => {
    process.env.DC_API_SIGNER = 'x5c';
    process.env.X509_CLIENT_ID_PREFIX = 'x509_san_dns';

    expect(load().isEnvDefaultSignerX5c()).toBe(false);
  });

  test.each([
    [
      'REACT_APP_DC_API_SIGNER',
      'x509',
      /REACT_APP_DC_API_SIGNER must be "did" or "x5c"/,
    ],
    [
      'REACT_APP_X509_CLIENT_ID_PREFIX',
      'x509_san_uri',
      /REACT_APP_X509_CLIENT_ID_PREFIX must be "x509_hash" or "x509_san_dns"/,
    ],
  ])('fails on %s=%s', (name, value, message) => {
    process.env[name] = value;

    expect(load).toThrow(message);
  });
});
