# Genera le icone PNG (senza librerie esterne).
import zlib, struct, sys
def png(path, n):
    bg=(17,17,17); scr=(139,172,15); dark=(48,98,48)
    rows=[]
    for y in range(n):
        row=bytearray([0])
        for x in range(n):
            u,v=x/n,y/n
            c=bg
            if 0.18<u<0.82 and 0.18<v<0.70: c=dark
            if 0.24<u<0.76 and 0.24<v<0.64: c=scr
            if (u-0.35)**2+(v-0.82)**2<0.004 or (u-0.65)**2+(v-0.82)**2<0.004: c=(139,29,58)
            row+=bytes(c)
        rows.append(bytes(row))
    raw=zlib.compress(b''.join(rows),9)
    ch=lambda t,d: struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d))
    open(path,'wb').write(b'\x89PNG\r\n\x1a\n'+ch(b'IHDR',struct.pack('>IIBBBBB',n,n,8,2,0,0,0))+ch(b'IDAT',raw)+ch(b'IEND',b''))
for n in (180,192,512): png(f'web/icons/icon-{n}.png', n)
