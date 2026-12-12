SECRET='CsKieaeZBOlBLx6wrfvYkIEB'
ORDER_ID='order_TuWsADJR5XnTrS'
URL='http://localhost:8080/orders/webhook'

BODY='{"event":"payment.captured","payload":{"payment":{"entity":{"id":"pay_TEST123","order_id":"'"$ORDER_ID"'","status":"captured"}}}}'

SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | awk '{print $NF}')

curl -i -X POST "$URL" \
  -H "Content-Type: application/json" \
  -H "x-razorpay-signature: $SIG" \
  --data-raw "$BODY"
