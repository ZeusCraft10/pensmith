# Test-only TLS certificate

`cert.pem` and `key.pem` are a self-signed certificate for `127.0.0.1` and
`localhost`, and its private key, valid for 100 years. They exist so that a
test can start a local HTTPS server that a client must refuse
(`DEPTH_ZERO_SELF_SIGNED_CERT`), and see that a request refused at the
handshake was never read by the server.

The key protects nothing: it was made for these tests, is committed on
purpose, and is trusted by nothing. Do not use it anywhere else, and do not
add it to a trust store.

They were made with:

```sh
openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem \
  -days 36500 -subj "/CN=127.0.0.1" -addext "subjectAltName=IP:127.0.0.1,DNS:localhost"
```
