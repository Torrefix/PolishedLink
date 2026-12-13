; ROM di prova del cavo: invia VALUE e scrive in cart RAM ($A000) il byte ricevuto.
SECTION "entry", ROM0[$100]
    nop
    jp Start
    ds $150 - @, 0
Start:
    di
    ld a, $0A
    ld [$0000], a          ; abilita la RAM della cartuccia
    ld a, VALUE
    ldh [$FF01], a           ; SB
IF MASTER
    ld bc, $4000           ; aspetta che l'altra console sia pronta
.delay
    dec bc
    ld a, b
    or c
    jr nz, .delay
ENDC
    ld a, SCVAL
    ldh [$FF02], a           ; SC: avvia (master) o attende (slave)
.wait
    ldh a, [$FF02]
    bit 7, a
    jr nz, .wait
    ldh a, [$FF01]
    ld [$A000], a
    ld a, $AA
    ld [$A001], a          ; segnale "fatto"
.loop
    jr .loop
